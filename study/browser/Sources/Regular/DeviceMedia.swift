import SwiftUI
import Foundation
import UIKit
import AVFoundation

// The offline session never requests hardware access.
enum AVAudioApplication {
    static func requestRecordPermission()async->Bool {print("⚠ No microphone in the preview");return false}
}
let AVFormatIDKey="format",AVSampleRateKey="sampleRate",AVNumberOfChannelsKey="channels",AVEncoderBitRateKey="bitRate",kAudioFormatMPEG4AAC=0
struct AVAudioSession {
    enum Category {case record}
    enum Mode {case `default`}
    enum Option {case notifyOthersOnDeactivation}
    static func sharedInstance()->Self{Self()}
    func setCategory(_ category:Category,mode:Mode)throws{throw APIError(status:501)}
    func setAllowHapticsAndSystemSoundsDuringRecording(_ value:Bool)throws{throw APIError(status:501)}
    func setActive(_ active:Bool,options:Option?=nil)throws{if active{throw APIError(status:501)}}
}
final class AVAudioRecorder {
    var isMeteringEnabled=false,isRecording=false
    let currentTime:Double=0
    init(url:URL,settings:[String:Int])throws{throw APIError(status:501)}
    func record()->Bool{false}
    func stop(){}
    func updateMeters(){}
    func averagePower(forChannel index:Int)->Float{-160}
}
struct AVAudioPlayer {
    let duration:Double=0
    init(contentsOf url:URL)throws{throw APIError(status:501)}
}
final class AVAssetImageGenerator {
    enum Time {case zero}
    struct Frame {let image:CGImage}
    var appliesPreferredTrackTransform=false,maximumSize=CGSize.zero
    init(asset:AVURLAsset){}
    func image(at time:Time)async throws->Frame{throw APIError(status:501,message:"⚠ Video decoding is unavailable in preview")}
}
extension CGRect {
    func applying(_ turn:VideoTransform)->CGRect { CGRect(origin:origin,size:size.applying(turn)) }
}
let kCGImageSourceShouldCacheImmediately="cache-now"
extension CGImage {var bytesPerRow:Int{4*width}}
final class NSCache<Key:Hashable,Value> {
    var totalCostLimit=0
    private var entries=[Key:(Value,Int)]()
    private var order=[Key]()
    private var total=0
    func object(forKey key:Key)->Value? {entries[key]?.0}
    func setObject(_ value:Value,forKey key:Key,cost:Int){
        removeObject(forKey:key)
        entries[key]=(value,cost);order.append(key);total+=cost
        while totalCostLimit>0,total>totalCostLimit,let first=order.first {removeObject(forKey:first)}
    }
    func removeObject(forKey key:Key){
        if let (_,cost)=entries.removeValue(forKey:key){total-=cost;order.removeAll{$0==key}}
    }
    func removeAllObjects(){order=[];total=0;entries=[:]}
}
extension Bundle {
    func path(forResource name:String,ofType ext:String,inDirectory sub:String)->String? {
        guard let item=url(forResource:name,withExtension:ext,subdirectory:sub) else{return nil}
        let local=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+"."+ext)
        do{try item.bytes.write(to:local);return local.path}catch{return nil}
    }
}
extension UIApplication {
    static let didReceiveMemoryWarningNotification="memory warning"
}
extension NotificationCenter {
    func addObserver(_ observer:NSObject,selector:@MainActor @escaping()->Void,name:String,object:Any?){
        // No iOS memory pressure events. The cache enforces its cost limit itself.
    }
}
struct UITextInputMode {
    static let currentInputModeDidChangeNotification=Notification.Name("inputMode")
    var primaryLanguage:String?
}
extension Notification {var object:Any? {nil}}
extension UIResponder {static let keyboardDidHideNotification=Notification.Name("keyboardHide")}
