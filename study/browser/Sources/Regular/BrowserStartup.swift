import Foundation
import SwiftUI
// The WASI app has no protected iPhone files. ENOENT is a missing file,
// separate from the locked-file result. No app path is opened on Linux.
enum Darwin { static func open(_ path:String,_ flags:Int32)->Int32 {-1} }
let O_RDONLY:Int32=0,errno:Int32=2,EPERM:Int32=1,EACCES:Int32=13
func close(_ fd:Int32){}
extension Logger {func notice(_ message:String){print(category+": "+message)}}
extension URL {static var libraryDirectory:URL{URL(fileURLWithPath:"/Library")}}
extension Dictionary where Key==String, Value==Any {
    init?(contentsOf file:URL){return nil}
}
extension UserDefaults {
    func object(forKey key:String)->Any?{string(forKey:key) ?? dictionary(forKey:key) as Any?}
    func set(_ value:Any,forKey key:String) {
        switch value {
        case let text as String:set(text,forKey:key)
        case let flag as Bool:set(flag,forKey:key)
        case let number as Int:set(number,forKey:key)
        case let dictionary as [String:Any]:set(dictionary,forKey:key)
        default:print("Unsupported setting type")
        }
    }
}
