@_spi(Renderer) import SwiftUI
import Foundation

// Inspect file signatures in the volatile browser store. No native file URLs.
typealias CFData=Data
typealias CFURL=URL
func autoreleasepool<T>(invoking operation:()throws->T) rethrows->T {try operation()}
extension URL {
    func deletingPathExtension()->URL {
        guard let dot=lastPathComponent.lastIndex(of:"."),dot != lastPathComponent.startIndex else{return self}
        return deletingLastPathComponent().appendingPathComponent(String(lastPathComponent[..<dot]))
    }
}
final class FileHandle {
    private var bytes:Data
    init(forReadingFrom file:URL)throws {
        guard file.isFileURL else{throw CocoaError(.fileReadUnknown)}
        bytes=try Data(contentsOf:file)
    }
    func read(upToCount size:Int)throws->Data? {
        guard !bytes.isEmpty else{return nil}
        let result=Data(bytes.prefix(max(0,size)))
        bytes=Data(bytes.dropFirst(result.count))
        return result
    }
    func close()throws{bytes=Data()}
}
let kCGImagePropertyPixelWidth="width",kCGImagePropertyPixelHeight="height",kCGImagePropertyOrientation="orientation"
let kCGImageSourceCreateThumbnailFromImageAlways="always",kCGImageSourceCreateThumbnailFromImageIfAbsent="whenMissing"
let kCGImageSourceCreateThumbnailWithTransform="transform", kCGImageSourceThumbnailMaxPixelSize="maxSize"
let kCGImageSourceShouldCache="cache",kCGImageDestinationLossyCompressionQuality="quality"
struct CGImageSource {
    var local:String?
    let type:String,width:Int,height:Int
    init?(_ data:Data) {
        if let name=LocalPicture.name(data){
            type="public.svg-image";width=820;height=616;local=name
            return
        }
        let bytes=Array(data.prefix(1048576))
        guard bytes.count>=24 else{return nil}
        func pair(_ offset:Int)->Int{Int(bytes[offset])*256+Int(bytes[offset+1])}
        if bytes.starts(with:[137,80,78,71,13,10,26,10]), bytes[12..<16].elementsEqual("IHDR".utf8),
           pair(16)==0,pair(20)==0 {
            type="public.png";width=pair(18);height=pair(22)
        } else if bytes.starts(with:[255,216,255]) {
            var n=2
            while n+9<bytes.count && bytes[n]==255 {
                if [192,193,194].contains(bytes[n+1]) {break}
                let length=pair(n+2)
                guard length>=2 else{return nil}
                n+=2+length
            }
            guard n+9<bytes.count,bytes[n]==255,[192,193,194].contains(bytes[n+1]) else{return nil}
            type="public.jpeg";width=pair(n+7);height=pair(n+5)
        } else {return nil}
        guard width>0,height>0,width<=16384,height<=16384 else{return nil}
    }
}
func CGImageSourceCreateWithData(_ data:Data,_ options:CFDictionary?)->CGImageSource? {CGImageSource(data)}
func CGImageSourceCreateWithURL(_ url:URL,_ options:CFDictionary?)->CGImageSource? {
    guard url.isFileURL, let data=try? Data(contentsOf:url) else{return nil}
    return CGImageSource(data)
}
func CGImageSourceGetType(_ source:CGImageSource)->String? {source.type}
func CGImageSourceGetCount(_ source:CGImageSource)->Int {1}
func CGImageSourceCopyPropertiesAtIndex(_ source:CGImageSource,_ index:Int,_ options:CFDictionary?)->Any? {
    guard index==0 else{return nil}
    return ["width":Double(source.width),"height":Double(source.height)]
}
// A request to decode, reorient, or transcode a photo must fail visibly.
// Never return the input as a successful resized or re-encoded image.
private let unavailableImage="⚠ Native photo decoding and JPEG export need an iPhone."
func CGImageSourceCreateImageAtIndex(_ source:CGImageSource,_ index:Int,_ options:CFDictionary?)->CGImage? {
    if let name=source.local,index==0{return CGImage(name:name)}
    print(unavailableImage);return nil
}
func CGImageSourceCreateThumbnailAtIndex(_ source:CGImageSource,_ index:Int,_ options:CFDictionary?)->CGImage? {
    if let name=source.local,index==0{return CGImage(name:name)}
    print(unavailableImage);return nil
}
extension CGColorSpace {enum Model {case rgb};var model:Model {.rgb}}
func CGColorSpaceCreateDeviceRGB()->CGColorSpace {CGColorSpace(name:CGColorSpace.sRGB)!}
extension CGImage {
    var alphaInfo:CGImageAlphaInfo {.premultipliedLast}
    var colorSpace:CGColorSpace? {CGColorSpaceCreateDeviceRGB()}
}
struct CIImage {
    let cgImage:CGImage
    func orientationTransform(forExifOrientation orientation:Int32)->CGAffineTransform {
        preconditionFailure(unavailableImage)
    }
}
extension CGContext {
    func setShouldAntialias(_ flag:Bool){preconditionFailure(unavailableImage)}
    func concatenate(_ t:CGAffineTransform){preconditionFailure(unavailableImage)}
}
enum CGImageDestination {}
func CGImageDestinationCreateWithData(_ data:NSMutableData,_ type:String,_ count:Int,_ options:CFDictionary?)->CGImageDestination? {
    print(unavailableImage);return nil
}
func CGImageDestinationAddImage(_ destination:CGImageDestination,_ image:CGImage,_ options:CFDictionary?){ }
func CGImageDestinationFinalize(_ destination:CGImageDestination)->Bool {false}
extension CGRect {
    func applying(_ t:CGAffineTransform)->CGRect {
        let x1=t.a*minX, x2=t.a*maxX, x3=t.c*minY, x4=t.c*maxY
        let y1=t.b*minX, y2=t.b*maxX, y3=t.d*minY, y4=t.d*maxY
        return CGRect(x:min(x1,x2)+min(x3,x4)+t.tx,y:min(y1,y2)+min(y3,y4)+t.ty,
                      width:abs(x2-x1)+abs(x4-x3),height:abs(y2-y1)+abs(y4-y3))
    }
}

// Only exact copies of these two local drawings can name a browser asset.
enum LocalPicture {
    static let files=["lake","dusk"]
    static func name(_ data:Data)->String? {
        guard data.count<4096 else{return nil}
        return files.map{$0+".svg"}.first{PreviewBundle.imageData($0)==data}
    }
    static func bytes(_ url:URL)->Data? {
        for key in files {
            let root="/api/conversation/conversations/demo/files/"+key
            if url.path==root || url.path==root+"/chat-preview" {return PreviewBundle.imageData(key+".svg")}
        }
        return nil
    }
}
