@_exported import SwiftUIWebAVFoundation
import SwiftUI
import Foundation

extension UIImage {
    init?(contentsOfFile path:String) { guard let data=try? Data(contentsOf:URL(fileURLWithPath:path)),let name=LocalPicture.name(data) else{return nil}; self.init(local:name) }
    var size:CGSize { CGSize(width:820,height:616) }
}
@MainActor class UIViewController {
    var presentedViewController:UIViewController?
    weak var presentingViewController:UIViewController?
    var isBeingPresented=false,isBeingDismissed=false
    var children:[UIViewController]=[]
    func addChild(_ child:UIViewController){child.parent=self;children.append(child)}
    func willMove(toParent parent:UIViewController?){}
    func removeFromParent(){parent?.children.removeAll{$0===self};parent=nil}
    func present(_ next:UIViewController,animated:Bool){
        presentedViewController=next;next.presentingViewController=self
        WindowPresenter.shared.present(next)
    }
    func dismiss(animated:Bool){
        presentingViewController?.presentedViewController=nil
        presentingViewController=nil
        WindowPresenter.shared.hide(self)
        viewDidDisappear(animated)
    }
    func viewDidDisappear(_ animated:Bool){}
    var view=UIView()
    let traitCollection=UITraitCollection()
    let navigationItem=UINavigationItem()
    weak var parent:UIViewController?
    var navigationController:UINavigationController? {parent as? UINavigationController}
    init(nibName:String?=nil,bundle:Bundle?=nil){}
    func registerForTraitChanges<T>(_ traits:[UITraitPreferredContentSizeCategory.Type],handler:(T,UITraitCollection)->Void){}
    func loadView(){}
    func viewWillAppear(_ animated:Bool){}
    func viewDidAppear(_ animated:Bool){}
    func viewWillDisappear(_ animated:Bool){}
    func viewDidLayoutSubviews(){}
    func didMove(toParent parent:UIViewController?){self.parent=parent}
    var content:AnyView {
        if let child=children.first{return child.content}
        guard let attributes=navigationItem.standardAppearance else {return AnyView(Unsupported("View controller"))}
        return AnyView(BrowserTitleStyle(appearance:attributes).frame(width:0,height:0))
    }
}
@MainActor class UIHostingController<Page:View>:UIViewController {
    var rootView:Page
    init(rootView:Page){self.rootView=rootView}
    override var content:AnyView { AnyView(rootView) }
}
protocol UIPageViewControllerDelegate:AnyObject {}
@MainActor protocol UIPageViewControllerDataSource:AnyObject {
    func pageViewController(_ controller:UIPageViewController,viewControllerBefore page:UIViewController)->UIViewController?
    func pageViewController(_ controller:UIPageViewController,viewControllerAfter page:UIViewController)->UIViewController?
}
@MainActor final class UIPageViewController:UIViewController {
    enum Transition {case scroll}
    enum Direction {case forward}
    enum Orientation {case horizontal}
    weak var delegate:UIPageViewControllerDelegate?
    weak var dataSource:UIPageViewControllerDataSource?
    var viewControllers:[UIViewController]?
    init(transitionStyle:Transition,navigationOrientation:Orientation) {}
    func setViewControllers(_ controls:[UIViewController],direction:Direction,animated:Bool){viewControllers=controls}
    override var content:AnyView {
        guard let page=viewControllers?.first else {return AnyView(Unsupported("No picture"))}
        return AnyView(VStack {if dataSource != nil { Unsupported("Multiple pictures") }; page.content })
    }
}
@MainActor protocol UIViewControllerRepresentable:View {
    associatedtype Coordinator=Void
    associatedtype UIViewControllerType:UIViewController
    typealias Context=NativeContext<Coordinator>
    func makeCoordinator()->Coordinator
    func makeUIViewController(context:Context)->UIViewControllerType
    func updateUIViewController(_ controller:UIViewControllerType,context:Context)
}
extension UIViewControllerRepresentable where Coordinator==Void {func makeCoordinator() {}}
extension UIViewControllerRepresentable {
    var body:some View {
        let context=Context(coordinator:makeCoordinator())
        let controller=makeUIViewController(context:context)
        let parent=UINavigationController()
        let _=controller.didMove(toParent:parent)
        let _=controller.loadView()
        let _=controller.viewWillAppear(false)
        let _=updateUIViewController(controller,context:context)
        let _=controller.viewDidLayoutSubviews()
        let _=controller.viewDidAppear(false)
        return controller.content
    }
}
struct NSCoder {}
enum UIAccessibility {static let isReduceMotionEnabled=false}
protocol UIScrollViewDelegate:AnyObject {}
@MainActor class UIImageView:UIView {
    enum Mode {case scaleAspectFit}
    var contentMode=Mode.scaleAspectFit
    var image:UIImage?
    init(image:UIImage){self.image=image;super.init(frame:.zero);accessibilityTraits = .image}
}
@MainActor class UITapGestureRecognizer {
    weak var delegate:UIGestureRecognizerDelegate?
    var numberOfTapsRequired=1,point=CGPoint.zero
    let action:(UITapGestureRecognizer)->Void
    var cancelsTouchesInView=false
    init(target:AnyObject,action:@escaping(UITapGestureRecognizer)->Void){self.action=action}
    func location(in view:UIView)->CGPoint {point}
}
extension Color {init(white:Double,alpha:Double) {self=Color(white:white).opacity(alpha)}}
@MainActor class UIScrollView:UIView {
    var refreshControl:UIRefreshControl?
    var alwaysBounceVertical=false
    var onOffset:(()->Void)?
    var contentSize=CGSize.zero
    var contentOffset=CGPoint.zero {didSet {bounds.origin=contentOffset;onOffset?()}}
    var contentInset=UIEdgeInsets(top:0,left:0,bottom:0,right:0)
    var adjustedContentInset:UIEdgeInsets {contentInset}
    var isTracking=false
    weak var delegate:UIScrollViewDelegate?
    var maximumZoomScale:Double=1,minimumZoomScale:Double=1,zoomScale:Double=1
    var showsVerticalScrollIndicator=true,showsHorizontalScrollIndicator=true
    var image:UIImageView?,tap:UITapGestureRecognizer?
    override init(frame:CGRect){super.init(frame:frame)}
    override func layoutSubviews(){}
    func setZoomScale(_ scale:CGFloat,animated:Bool){zoomScale=scale}
    func zoom(to rect:CGRect,animated:Bool){zoomScale=min(maximumZoomScale,bounds.width/rect.width)}
    func addGestureRecognizer(_ recognizer:UITapGestureRecognizer){tap=recognizer}
    func addSubview(_ view:UIImageView){image=view}
    override var component:String {"zoom-picture"}
    override var payload:String {image?.image?.name ?? ""}
    override func receive(_ data:String){
        let coord=data.split(separator:",").compactMap{Double($0)}
        guard coord.count==4,let tap else{return}
        bounds=CGRect(x:0,y:0,width:coord[2],height:coord[3])
        layoutSubviews()
        tap.point=CGPoint(x:coord[0],y:coord[1])
        tap.action(tap)
    }
}
extension AVURLAsset {
    enum Playability { case isPlayable }
    func load(_ key:Playability) async throws -> Bool { isPlayable }
}
