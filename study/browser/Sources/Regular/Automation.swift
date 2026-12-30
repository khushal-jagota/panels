import SwiftUI
import Foundation

extension SavedSchedule.Timing.Repeat {
    static func _embeddedDecodeJSONValue(_ value:EmbeddedJSONValue)throws->Self {try Self(from:EmbeddedDecoder(value))}
}
@Observable final class LocalSchedules {
    static let shared=LocalSchedules()
    var enabled=true
    var times=["10:30"]
    var groups:[ScheduleGroup] {
        let timing=SavedSchedule.Timing(zone:"UTC",times:times,repeat:.daily)
        let time=(times.first ?? "10:30").split(separator:":").compactMap{Int($0)}
        let now=Date().timeIntervalSince1970
        let today=floor(now/86400)*86400+Double(time[0]*3600+time[1]*60)
        let next=today>now ? today : today+86400
        let row=SavedSchedule(id:"poster",paused:!enabled,managerState:nil,name:"Check the lake poster",kind:"wake",timing:timing,nextAt:next,lastAt:nil,result:nil,reason:nil)
        return [.init(manager:"The Boss",managerId:"chief",schedules:[row],charts:nil)]
    }
}
extension Resources {
    var admissionGeneration:Int {0}
    @MainActor func handle(_ entry:ResourceRegistration<[ScheduleGroup]>)->ResourceHandle<[ScheduleGroup]>{.init(value:LocalSchedules.shared.groups)}
    func handle(_ entry:ResourceRegistration<WatchList>)->ResourceHandle<WatchList>{.init(value:.init(groups:[],reads:[]))}
}

struct LocalScheduleChange:Decodable {
    let on:Bool?
    let times:[String]?
}
