import Foundation

/// The service that passes locked notifications on to Apple. It gets no cookie and no device ID.
struct PushService: Sendable {
    static let address = URL(string: "https://push.regularstaff.com")!

    enum Answer: Equatable {
        case saved, deleted, asked
        case closed, wrongKey, proofNeeded, oldRevision(Int)
        case unavailable(retryAfter: Double?)
        case refused(Int)
    }
    struct Unavailable: LocalizedError {
        var errorDescription: String? { "Our push service did not answer." }
    }

    let session: URLSession

    init(session: URLSession) { self.session = HomeLocation.probeSession(session) }

    /// The service sends the proof to this token through Apple.
    func askForProof(token: String) async -> Answer {
        guard let body = try? JSONEncoder().encode(["token": token]) else { return .refused(0) }
        return await send("POST", path: "v1/proofs", phoneKey: nil, body: body)
    }

    func put(_ pass: PushPass, proof: String?) async -> Answer {
        struct Body: Encodable {
            struct Addresses: Encodable { let alert, card_start, card_update: PushAddress? }
            let revision: Int
            let proof: String?
            let addresses: Addresses
        }
        let body = Body(revision: pass.revision, proof: proof, addresses: .init(alert: pass.alert, card_start: pass.cardStart, card_update: pass.cardUpdate))
        guard let data = try? JSONEncoder().encode(body) else { return .refused(0) }
        return await send("PUT", path: "v1/passes/\(pass.id)", phoneKey: pass.phoneKey, body: data)
    }

    func delete(_ entry: PushPassDelete) async -> Answer {
        await send("DELETE", path: "v1/passes/\(entry.id)", phoneKey: entry.phoneKey, body: nil)
    }

    private func send(_ method: String, path: String, phoneKey: String?, body: Data?) async -> Answer {
        struct Reply: Decodable { let code: String; let revision: Int?; let retry_after: Double? }
        var request = URLRequest(url: Self.address.appending(path: path), timeoutInterval: RequestLimits.short)
        request.httpMethod = method
        if let phoneKey { request.setValue("Bearer " + phoneKey, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        guard let (data, response) = try? await session.data(for: request, delegate: DirectRequest.shared),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .unavailable(retryAfter: nil) }
        let reply = try? JSONDecoder().decode(Reply.self, from: data)
        switch (status, reply?.code) {
        case (200, "saved"): return .saved
        case (200, "deleted"): return .deleted
        case (200, "asked"): return .asked
        case (403, "proof_needed"): return .proofNeeded
        case (410, "deleted"): return .closed
        case (403, "wrong_key"): return .wrongKey
        case (409, "old_revision"): return .oldRevision(reply?.revision ?? 0)
        case (400, _): return .refused(status)
        default: return .unavailable(retryAfter: reply?.retry_after)
        }
    }
}
