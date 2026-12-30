@_spi(Renderer) import SwiftUI
import Foundation
import CPreviewDigest
import SwiftUIWebWeb

// A read-only directory from the selected app revision.
struct BrowserResource {let bytes:Data}
extension Bundle {
    func url(forResource name:String,withExtension ext:String,subdirectory:String) -> BrowserResource? {
        guard subdirectory=="felt",let bytes=PreviewBundle.imageData(name+"."+ext) else {return nil}
        return BrowserResource(bytes:bytes)
    }
}
typealias NSData=Data
extension Data {
    init(contentsOf file:BrowserResource) throws {self=file.bytes}
    enum Algorithm {case zlib}
    func subdata(in range:Range<Int>)->Data {Data(Array(self)[range])}
    func decompressed(using algorithm:Algorithm) throws ->Data {
        let input=[UInt8](self)
        var bytes=[UInt8](repeating:0,count:1024*1024)
        let count=preview_inflate(&bytes,1024*1024,input,UInt32(input.count))
        guard count>=0 else {throw CocoaError(.fileReadCorruptFile)}
        return Data(bytes.prefix(Int(count)))
    }
}

struct CGColorSpace {
    static let sRGB="sRGB"
    init?(name:String){guard name==Self.sRGB else {return nil}}
}
struct CGColor {
    let srgbRed,green,blue,alpha:Double
    var css:String {"rgba(\(srgbRed*255),\(green*255),\(blue*255),\(alpha))"}
}
typealias CFArray=[CGColor]
struct CGGradient {
    let stops:String
    init?(colorsSpace:CGColorSpace,colors:CFArray,locations:[CGFloat]){
        guard colors.count==locations.count else {return nil}
        stops=zip(colors,locations).map{"\($1) \($0.css)"}.joined(separator:" ")
    }
}
enum CGGradientDrawingOptions {case drawsBeforeStartLocation,drawsAfterEndLocation}
enum CGImageAlphaInfo:UInt32 {case none=0,premultipliedLast=1,premultipliedFirst=2,noneSkipLast=5,noneSkipFirst=6}
struct CGBitmapInfo {let rawValue:UInt32}
struct CGDataProvider {
    let data:Data
    init?(data:Data){self.data=data}
}
func CFDataCreate(_ allocator:Never?,_ bytes:[UInt8],_ count:Int) -> Data? {
    guard count<=bytes.count else {return nil}
    return Data(bytes.prefix(count))
}
extension CGPath {
    convenience init(ellipseIn rect:CGRect,transform:CGAffineTransform?) {
        self.init()
        path=Path(ellipseIn:rect)
    }
    convenience init(roundedRect rect:CGRect,cornerWidth:CGFloat,cornerHeight:CGFloat,transform:CGAffineTransform?) {
        self.init()
        path=Path(roundedRect:rect,cornerSize:CGSize(width:cornerWidth,height:cornerHeight))
    }
}
extension CGMutablePath {
    func addArc(tangent1End a:CGPoint,tangent2End b:CGPoint,radius:CGFloat) {
        path.addArc(tangent1End:a,tangent2End:b,radius:radius)
    }
}
struct CGImage:Sendable {
    enum Intent {case defaultIntent}
    let width,height:Int
    let name:String
    let drawing:String
    init(name:String) {self.name=name;width=96;height=96;drawing=""}
    init(width:Int,height:Int,drawing:String) {
        self.width=width;self.height=height;self.drawing=drawing;name=""
    }
    init?(width:Int,height:Int,bitsPerComponent:Int,bitsPerPixel:Int,bytesPerRow:Int,space:CGColorSpace,
          bitmapInfo:CGBitmapInfo,provider:CGDataProvider,decode:[CGFloat]?,shouldInterpolate:Bool,intent:Intent) {
        guard bitsPerComponent==8,bitsPerPixel==32,bytesPerRow==4*width,
              bitmapInfo.rawValue==1,provider.data.count==bytesPerRow*height else {return nil}
        self.init(width:width,height:height,drawing:"rgba "+provider.data.base64EncodedString())
    }
    func cropping(to rect:CGRect)->Self? {
        guard !drawing.isEmpty,let context=CGContext(data:nil,width:Int(rect.width),height:Int(rect.height),
              bitsPerComponent:8,bytesPerRow:0,space:CGColorSpace(name:"sRGB")!,bitmapInfo:1) else {return nil}
        context.draw(self,in:CGRect(x:-rect.minX,y:rect.maxY-CGFloat(height),width:CGFloat(width),height:CGFloat(height)))
        return context.makeImage()
    }
}

// Send numeric Core Graphics operations and SwiftUIWeb's own SVG path data.
// The browser creates a bitmap for the Image. Swift still owns the screen.
final class CGContext {
    enum Quality {case high}
    enum End {case round,butt}
    var interpolationQuality=Quality.high
    private var commands=[String]()
    private var current=""
    private let width,height:Int
    init?(data:UnsafeMutableRawPointer?,width:Int,height:Int,bitsPerComponent:Int,bytesPerRow:Int,space:CGColorSpace,bitmapInfo:UInt32) {
        guard data==nil, width>0,height>0,width<=4096,height<=4096,bitsPerComponent==8,bitmapInfo==1 else {return nil}
        self.width=width;self.height=height
    }
    func makeImage()->CGImage? {CGImage(width:width,height:height,drawing:commands.joined(separator:"\n"))}
    func saveGState(){commands.append("save")}
    func restoreGState(){commands.append("restore")}
    func translateBy(x:CGFloat,y:CGFloat){commands.append("translate \(x) \(y)")}
    func scaleBy(x:CGFloat,y:CGFloat){commands.append("scale \(x) \(y)")}
    func rotate(by angle:CGFloat){commands.append("rotate \(angle)")}
    func setLineJoin(_ join:End){commands.append("join \(join)")}
    func setLineCap(_ cap:End){commands.append("cap \(cap)")}
    func setLineWidth(_ width:CGFloat){commands.append("width \(width)")}
    func setAlpha(_ alpha:CGFloat){commands.append("alpha \(alpha)")}
    func setFillColor(_ color:CGColor){commands.append("fillColor "+color.css)}
    func setStrokeColor(_ color:CGColor){commands.append("strokeColor "+color.css)}
    func setShadow(offset:CGSize,blur:CGFloat,color:CGColor){commands.append("shadow \(offset.width) \(-offset.height) \(blur) "+color.css)}
    func addPath(_ path:CGPath){current += path.path._svgPathData+" "}
    private func consume(_ operation:String){commands.append(operation+" "+current);current=""}
    func fillPath(){consume("fill")}
    func strokePath(){consume("stroke")}
    func clip(){consume("clip")}
    func clip(to rect:CGRect){commands.append("clip "+Path(rect)._svgPathData)}
    func beginTransparencyLayer(auxiliaryInfo:CFDictionary?){commands.append("layer")}
    func endTransparencyLayer(){commands.append("endLayer")}
    func draw(_ image:CGImage,in r:CGRect) {
        commands.append("image \(image.width) \(image.height) \(r.minX) \(r.minY) \(r.width) \(r.height)\n"+image.drawing+"\nend")
    }
    func drawLinearGradient(_ g:CGGradient,start:CGPoint,end:CGPoint,options:[CGGradientDrawingOptions]){
        commands.append("linear \(start.x) \(start.y) \(end.x) \(end.y) "+g.stops)
    }
    func drawRadialGradient(_ g:CGGradient,startCenter a:CGPoint,startRadius ra:CGFloat,endCenter b:CGPoint,endRadius rb:CGFloat,options:[CGGradientDrawingOptions]){
        commands.append("radial \(a.x) \(a.y) \(ra) \(b.x) \(b.y) \(rb) "+g.stops)
    }
}
struct BrowserBitmap:DOMViewRepresentable {
    private let state:String
    init(decorative image:CGImage,scale:CGFloat){
        state="\(image.width) \(image.height)\n"+image.drawing
    }
    func interpolation(_ quality:CGContext.Quality)->Self {self}
    func makeDOMView(context:Context)->DOMView {DOMView(component:"core-bitmap",state:state)}
    func updateDOMView(_ view:DOMView,context:Context){view.state=state}
}
