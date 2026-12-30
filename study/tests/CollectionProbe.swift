import SwiftUI
struct CollectionProbe:View {
    struct Lake:Identifiable, Equatable {let id:String; var text:String}
    @State var lakes=(1...12).map {Lake(id:String($0),text:"Lake "+String($0))}
    @State var scroll=ConversationThreadScroll()
    var body:some View {
        VStack {
            ConversationThreadList(entries:lakes,scroll:scroll,bottomAligned:false,animatesInserts:false,
                topInset:0,bottomInset:0,rises:{_ in false},gap:{$0.id=="1" ? 0:4},holdsPlace:{_ in true},
                moving:{_ in},dragStarted:{},scrolledFromTop:{_ in},endEditing:{},drawing:0) { lake in
                    Text(lake.text).foregroundStyle(Color.white).frame(width:300,height:42).background(Color.blue)
                }.frame(width:300,height:180)
            Button("Revise"){if let i=lakes.firstIndex(where:{$0.id=="2"}){lakes[i].text="Revised"}}
            Button("Insert"){if lakes.count==12 {lakes.insert(.init(id:"13",text:"Lake 13"),at:1)}}
            Button("Append"){if lakes.count==13 {lakes.append(.init(id:"14",text:"Lake 14"))}}
        }
    }
}
