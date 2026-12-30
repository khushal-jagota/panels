// UIKit surface used by the app's custom chat layout. One section, identified cells.
import SwiftUI
import Foundation
import SwiftUIWebWeb

struct IndexPath:Hashable {var item:Int,section:Int}
struct NSDiffableDataSourceSnapshot<Section:Hashable,Item:Hashable>{
    private(set) var sections:[Section]=[]
    private(set) var itemIdentifiers:[Item]=[]
    fileprivate var dirty:Set<Item>=[]
    mutating func appendSections(_ ids:[Section]){sections+=ids}
    mutating func appendItems(_ ids:[Item]){itemIdentifiers+=ids}
    mutating func reconfigureItems(_ ids:[Item]){dirty.formUnion(ids)}
}
@MainActor final class UICollectionViewDiffableDataSource<Section:Hashable,Item:Hashable>{
    typealias Snapshot=NSDiffableDataSourceSnapshot<Section,Item>
    unowned let collection:UICollectionView
    let provider:(UICollectionView,IndexPath,Item)->UICollectionViewCell?
    private var current=Snapshot()
    init(collectionView:UICollectionView,cellProvider:@escaping (UICollectionView,IndexPath,Item)->UICollectionViewCell?){
        collection=collectionView
        provider=cellProvider
    }
    func snapshot()->Snapshot{current}
    func applySnapshotUsingReloadData(_ next:Snapshot){install(next,reload:true)}
    func apply(_ next:Snapshot,animatingDifferences:Bool){install(next,reload:false)}
    private func install(_ next:Snapshot,reload:Bool){
        let old=current.itemIdentifiers
        let previous=Dictionary(uniqueKeysWithValues:zip(old,collection.cells))
        current=next
        current.dirty=[]
        let retained=Set(next.itemIdentifiers)
        for (id,cell) in previous where reload || !retained.contains(id){cell.prepareForReuse()}
        collection.cells=next.itemIdentifiers.enumerated().map { index,id in
            if !reload,let cell=previous[id],!next.dirty.contains(id){return cell}
            let path=IndexPath(item:index,section:0)
            collection.reconfiguring=reload ? nil:previous[id]
            defer {collection.reconfiguring=nil}
            guard let cell=provider(collection,path,id) else {
                let missing=UICollectionViewCell()
                missing.contentConfiguration=UIHostingConfiguration{Unsupported("Missing collection cell")}
                return missing
            }
            cell.superview=collection
            return cell
        }
        collection.collectionViewLayout.invalidateLayout()
    }
}
@MainActor struct UIHostingConfiguration {
    let content:AnyView
    init<C:View>(@ViewBuilder _ build:()->C){content=AnyView(build())}
    func margins(_ edges:Edge.Set,_ value:CGFloat)->Self{self}
    func minSize(height:CGFloat)->Self{self}
}
struct BackgroundConfiguration {static func clear()->Self{Self()}}
@MainActor class UICollectionViewCell:UIView {
    let contentView=UIView()
    var contentConfiguration:UIHostingConfiguration?
    var backgroundConfiguration:BackgroundConfiguration?
    required override init(){super.init();contentView.superview=self;subviews=[contentView]}
    func prepareForReuse(){contentConfiguration=nil}
    func preferredLayoutAttributesFitting(_ attributes:UICollectionViewLayoutAttributes)->UICollectionViewLayoutAttributes{attributes}
}
final class UICollectionViewLayoutAttributes {
    var indexPath:IndexPath,frame=CGRect.zero,alpha:CGFloat=1
    var size:CGSize {get{frame.size}set{frame.size=newValue}}
    init(forCellWith indexPath:IndexPath){self.indexPath=indexPath}
    func copy()->Any {let a=UICollectionViewLayoutAttributes(forCellWith:indexPath);a.frame=frame;a.alpha=alpha;return a}
}
final class UICollectionViewLayoutInvalidationContext {var contentOffsetAdjustment=CGPoint.zero}
@MainActor class UICollectionViewLayout {
    weak var collectionView:UICollectionView?
    func prepare(){}
    var collectionViewContentSize:CGSize {.zero}
    func invalidateLayout(){collectionView?.needsLayout=true}
    func layoutAttributesForElements(in rect:CGRect)->[UICollectionViewLayoutAttributes]?{nil}
    func layoutAttributesForItem(at indexPath:IndexPath)->UICollectionViewLayoutAttributes?{nil}
    func shouldInvalidateLayout(forBoundsChange newBounds:CGRect)->Bool {false}
    func shouldInvalidateLayout(forPreferredLayoutAttributes preferred:UICollectionViewLayoutAttributes,withOriginalAttributes original:UICollectionViewLayoutAttributes)->Bool {false}
    func invalidationContext(forPreferredLayoutAttributes preferred:UICollectionViewLayoutAttributes,withOriginalAttributes original:UICollectionViewLayoutAttributes)->UICollectionViewLayoutInvalidationContext{.init()}
    func targetContentOffset(forProposedContentOffset point:CGPoint)->CGPoint{point}
    func initialLayoutAttributesForAppearingItem(at indexPath:IndexPath)->UICollectionViewLayoutAttributes?{nil}
    func finalLayoutAttributesForDisappearingItem(at indexPath:IndexPath)->UICollectionViewLayoutAttributes?{nil}
}
@MainActor protocol UICollectionViewDelegate:UIScrollViewDelegate {
    func scrollViewDidScroll(_ scrollView:UIScrollView)
    func scrollViewWillBeginDragging(_ scrollView:UIScrollView)
    func scrollViewDidEndDragging(_ scrollView:UIScrollView,willDecelerate:Bool)
    func scrollViewShouldScrollToTop(_ scrollView:UIScrollView)->Bool
    func scrollViewDidScrollToTop(_ scrollView:UIScrollView)
    func scrollViewDidEndDecelerating(_ scrollView:UIScrollView)
    func scrollViewDidEndScrollingAnimation(_ scrollView:UIScrollView)
}
@MainActor class UICollectionView:UIScrollView {
    enum DismissMode {case interactive}
    enum Adjust {case always}
    var keyboardDismissMode=DismissMode.interactive,contentInsetAdjustmentBehavior=Adjust.always
    var alwaysBounceVertical=false,allowsSelection=false
    let collectionViewLayout:UICollectionViewLayout
    var cells:[UICollectionViewCell]=[],reconfiguring:UICollectionViewCell?
    var visibleCells:[UICollectionViewCell]{cells.filter{$0.frame.intersects(bounds)}}
    var needsLayout=true
    var callback:UICollectionViewDelegate? {delegate as? UICollectionViewDelegate}
    init(frame:CGRect,collectionViewLayout:UICollectionViewLayout){
        self.collectionViewLayout=collectionViewLayout
        super.init(frame:frame)
        collectionViewLayout.collectionView=self
    }
    struct CellRegistration<Cell:UICollectionViewCell,Item> {
        let configure:(Cell,IndexPath,Item)->Void
        init(_ configure:@escaping (Cell,IndexPath,Item)->Void){self.configure=configure}
    }
    func dequeueConfiguredReusableCell<Cell,Item>(using registration:CellRegistration<Cell,Item>,for path:IndexPath,item:Item)->Cell{
        let cell=(reconfiguring as? Cell) ?? Cell()
        registration.configure(cell,path,item)
        return cell
    }
    func cellForItem(at path:IndexPath)->UICollectionViewCell? {cells.indices.contains(path.item) ? cells[path.item]:nil}
    var publishOffset:(()->Void)?
    func setContentOffset(_ point:CGPoint,animated:Bool){
        contentOffset=point
        callback?.scrollViewDidScroll(self)
        publishOffset?()
        if animated {callback?.scrollViewDidEndScrollingAnimation(self)}
    }
    func layoutIfNeeded(){
        if needsLayout {needsLayout=false;layoutSubviews()}
    }
    override func layoutSubviews(){
        collectionViewLayout.prepare()
        contentSize=collectionViewLayout.collectionViewContentSize
        for (i,c) in cells.enumerated(){
            if let a=collectionViewLayout.layoutAttributesForItem(at:.init(item:i,section:0)){c.frame=a.frame}
        }
        subviews=cells
    }
    func fit(_ i:Int,height:CGFloat){
        let path=IndexPath(item:i,section:0)
        guard height>0,let cell=cellForItem(at:path),let original=collectionViewLayout.layoutAttributesForItem(at:path) else{return}
        cell.contentView.fittingHeight=height
        let preferred=cell.preferredLayoutAttributesFitting(original)
        if collectionViewLayout.shouldInvalidateLayout(forPreferredLayoutAttributes:preferred,withOriginalAttributes:original){
            let ctx=collectionViewLayout.invalidationContext(forPreferredLayoutAttributes:preferred,withOriginalAttributes:original)
            contentOffset.y+=ctx.contentOffsetAdjustment.y
            needsLayout=true
        }
    }
}
extension UIView {
    enum Priority {case required,fittingSizeLevel}
    enum AnimationOption {case curveEaseOut,allowUserInteraction}
    static var inheritedAnimationDuration:TimeInterval {0}
    static func performWithoutAnimation(_ action:()->Void){action()}
    static func animate(withDuration:TimeInterval,delay:TimeInterval,options:[AnimationOption],animations:()->Void,completion:((Bool)->Void)?=nil){animations();completion?(true)}
    func systemLayoutSizeFitting(_ proposed:CGSize,withHorizontalFittingPriority:Priority,verticalFittingPriority:Priority)->CGSize{CGSize(width:proposed.width,height:fittingHeight)}
    func insertSubview(_ child:UIView,at index:Int){child.superview=self;subviews.insert(child,at:index)}
    func removeFromSuperview(){superview?.subviews.removeAll{$0===self};superview=nil}
    func convert(_ box:CGRect,to ancestor:UIView)->CGRect {
        var result=box,view:UIView?=self
        while let child=view,child !== ancestor {result=result.offsetBy(dx:child.frame.minX,dy:child.frame.minY);view=child.superview}
        return result
    }
    func hitTest(_ point:CGPoint,with event:Int?)->UIView?{subviews.last{$0.frame.contains(point)} ?? self}
    func snapshotView(afterScreenUpdates:Bool)->UIView?{nil}
}
extension CAShapeLayer {
    var bounds:CGRect {.zero}
    func animationKeys()->[String]? {Array(animations.keys)}
    func removeAllAnimations(){animations.removeAll()}
    func presentation()->CAShapeLayer? {nil}
}
typealias CFTimeInterval=TimeInterval
@MainActor final class CADisplayLink {
    enum Queue {case main}
    enum Mode {case common}
    var targetTimestamp:CFTimeInterval {CACurrentMediaTime()+1}
    var tick:((CADisplayLink)->Void)?
    init(target:AnyObject,selector:@escaping(CADisplayLink)->Void){tick=selector}
    func add(to:Queue,forMode:Mode){Task { @MainActor in self.tick?(self) }}
    func invalidate(){tick=nil}
}
class WKWebView:UIView {}
class UITextField:UIView {}
extension UITextView {var isEditable:Bool{true}}
extension RegularStaffTiming {
    var duration:Double {0.25}
    func progress(at time:Double)->Double {min(1,time/duration)}
}
typealias UIEdgeInsets=EdgeInsets

// Keep the app's coordinator and layout across SwiftUI updates. DOM events carry
// only viewport geometry, row measurements and native scroll notifications.
@MainActor private final class CollectionStorage<V:UIViewRepresentable> {
    var pair:(V.UIViewType,V.Context)?
    func render(_ value:V)->V.UIViewType {
        if pair==nil {
            let context=V.Context(coordinator:value.makeCoordinator())
            let view=value.makeUIView(context:context)
            view.bounds.size=CGSize(width:402,height:600)
            pair=(view,context)
        }
        let (view,context)=pair!
        value.updateUIView(view,context:context)
        (view as! UICollectionView).layoutIfNeeded()
        return view
    }
    func close(){
        if let (view,context)=pair {V.dismantleUIView(view,coordinator:context.coordinator)}
        pair=nil
    }
}
struct CollectionHost<V:UIViewRepresentable>:View {
    let value:V
    @State private var storage=CollectionStorage<V>()
    @State private var revision=0
    var body:some View {
        let view=storage.render(value) as! UICollectionView
        let nodes=view.cells.enumerated().map { CollectionNode(id:ObjectIdentifier($0.element),index:$0.offset,cell:$0.element) }
        let state=String(revision)+"|"+String(view.contentOffset.y+view.contentInset.top)
        ScrollView {
            ZStack(alignment:.topLeading){
                ForEach(nodes){node in
                    if let content=node.cell.contentConfiguration {
                        content.content.frame(width:node.cell.frame.width,alignment:.leading)
                            .fixedSize(horizontal:false,vertical:true)
                            .accessibilityIdentifier("collection-item-"+String(node.index))
                            .offset(y:node.cell.frame.minY+view.contentInset.top)
                    } else {Unsupported("Unconfigured cell")}
                }
            }.frame(maxWidth:.infinity,minHeight:view.contentSize.height+view.contentInset.top+view.contentInset.bottom,alignment:.topLeading)
                .accessibilityIdentifier("collection-content")
        }
        .accessibilityIdentifier(view.accessibilityIdentifier)
        .background {CollectionEvents(state:state){data in
            if view.event(data){revision += 1}
        }}
        .onAppear{view.publishOffset={revision += 1}}
        .onDisappear{view.publishOffset=nil;storage.close()}
    }
}
private struct CollectionNode:Identifiable {
    let id:ObjectIdentifier;let index:Int;let cell:UICollectionViewCell
}
private struct CollectionEvents:DOMViewRepresentable {
    let state:String
    let received:(String)->Void
    func makeDOMView(context:Context)->DOMView{
        let d=DOMView(component:"ui-collection",state:state)
        d.onMessage=received
        return d
    }
    func updateDOMView(_ d:DOMView,context:Context){d.onMessage=received;d.state=state}
}
extension UICollectionView {
    func event(_ input:String)->Bool {
        let pieces=input.split(separator:",")
        let values=pieces.dropFirst().compactMap{Double($0)}
        switch pieces.first {
        case "size":
            guard values.count>=2 else{return false}
            let size=CGSize(width:values[0],height:values[1])
            if bounds.size != size {bounds.size=size;needsLayout=true;layoutIfNeeded()}
            for i in stride(from:2,to:values.count-1,by:2){fit(Int(values[i]),height:values[i+1])}
            layoutIfNeeded()
            callback?.scrollViewDidScroll(self)
            return true
        case "drag":
            isTracking=true
            callback?.scrollViewWillBeginDragging(self)
        case "y":
            guard let y=values.first else{return false}
            contentOffset.y=y-contentInset.top
            callback?.scrollViewDidScroll(self)
            layoutSubviews()
        case "end":
            isTracking=false
            callback?.scrollViewDidEndDragging(self,willDecelerate:false)
        case "top":
            if callback?.scrollViewShouldScrollToTop(self) != false {
                setContentOffset(CGPoint(x:0,y:-contentInset.top),animated:false)
                callback?.scrollViewDidScrollToTop(self)
            }
        case "tap":
            if let tap,values.count==2 {tap.point=CGPoint(x:values[0],y:values[1]+contentOffset.y);tap.action(tap)}
        default: break
        }
        return false
    }
}
