import SwiftUI
import Foundation

struct ViewOwner {}
struct ViewWindowRequest {}
struct ConversationSignal {
    struct Activity {let holdsWork:Bool,busyWords:String}
    let messageForOwner:Bool,activity:Activity?,spokenState:String
}
extension AppStore {
    var machines:[String] {["Demo"]}
    func setNavigationDemand(_ name:String,selected:ViewOwner,windows:[ViewWindowRequest]) {}
    func setNavigationDemand(_ name:String,_ windows:[ViewWindowRequest]) {}
    func withdrawNavigationDemand(_ name:String) {}
}
enum TicketMachine {
    static func name(_ locale:String?,machineId:String?,machineName:String?,machines:[String])->String {machineName ?? "Demo"}
    static func symbol(machineId:String?,machines:[String])->String {"desktopcomputer"}
}
extension RegularStaffTheme {
    enum Spinner {static let stroke:CGFloat=2, trackOpacity=0.3, compact:CGFloat=14,small:CGFloat=16,regular:CGFloat=20}
    enum Motion {static let loopSpin=0.9}
}
extension RegularStaffTheme.Item {static let ring:CGFloat=12}
extension RegularStaffTheme.Focus {static let spinnerTrack=RegularStaffTheme.border}
struct UITraitUserInterfaceStyle {}
struct UITraitCollection {}
extension UIColor {
    static let clear=UIColor(.clear)
    var cgColor:Color {value}
    func resolvedColor(with traits:UITraitCollection)->Self {self}
    func withAlphaComponent(_ alpha:Double)->Self {Self(value.opacity(alpha))}
}
struct UIBezierPath {
    let arcCenter:CGPoint,radius:CGFloat,startAngle:CGFloat,endAngle:CGFloat,clockwise:Bool
    var cgPath:Self {self}
}
final class CAShapeLayer {
    var fillColor:Color?,strokeColor:Color?,lineWidth:CGFloat=1,path:UIBezierPath?
    var parts:[CAShapeLayer]=[]
    var animations:[String:CABasicAnimation]=[:]
    func addSublayer(_ item:CAShapeLayer){parts.append(item)}
    func add(_ animation:CABasicAnimation,forKey key:String){animations[key]=animation}
    func removeAnimation(forKey key:String){animations[key]=nil}
    func animation(forKey key:String)->CABasicAnimation? {animations[key]}
}
struct CAMediaTimingFunction {enum Timing {case linear};let name:Timing}
func CACurrentMediaTime()->Double {Date().timeIntervalSince1970}
final class CABasicAnimation {
    var fromValue=0.0,toValue=0.0,duration=0.0,repeatCount=0.0,timeOffset=0.0
    var timingFunction:CAMediaTimingFunction?
    init(keyPath:String){}
}
extension View {func quietOnPaper()->some View {foregroundStyle(RegularStaffTheme.quietLabel)}}
