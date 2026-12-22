import AppKit
let a = CommandLine.arguments; let files = Array(a[2...]); let ims = files.map{NSImage(contentsOfFile:$0)!}
let r = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:350*ims.count,pixelsHigh:760,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:r)
for (i,m) in ims.enumerated(){ m.draw(in:NSRect(x:Double(i)*350,y:0,width:345,height:760)) }
try! r.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:a[1]))
