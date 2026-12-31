import Foundation

extension Outbox {
    /// Brings each failed share into its chat. Its folder goes after the outbox holds the share.
    func takeFailedShares(from directory: URL? = FailedShares.directory, files: URL = LocalStore.directory) async {
        guard let directory else { return }
        let shares = FailedShares.read(in: directory)
        guard !shares.isEmpty else { return }
        await store.waitForVideoStartupSweep()
        for (share, folder) in shares {
            let id = share.message.senderMessageId, server = LocalStore.server(share.home)
            do {
                if !hiddenMessages(server).contains(id) {
                    for file in share.message.content.compactMap(\.savedFile) {
                        let copy = file.fileURL(in: files)
                        guard !FileManager.default.fileExists(atPath: copy.path) else { continue }
                        try FileManager.default.createDirectory(at: copy.deletingLastPathComponent(), withIntermediateDirectories: true)
                        try FileManager.default.copyItem(at: file.fileURL(in: folder), to: copy)
                    }
                    try store.outgoing.takeFailedShare(share, server: server)
                }
                try FailedShares.remove(id, in: directory)
            } catch { store.saveError = "A share that did not go could not be saved: \(error.localizedDescription)" }
        }
    }
}
