"""Offline variants. Only the preview's sample inputs change."""
def prepare(support,choice):
    def replace(name,old,new):
        path=support/'Sources/Regular'/(name+'.swift')
        content=path.read_text()
        if content.count(old)!=1:raise ValueError('Missing fixture input in '+name)
        path.write_text(content.replace(old,new))
    if choice=='failures':
        replace('WorkerData','commandFailed=false','commandFailed=true')
        replace('WorkerData','id:"brief",label:"Brief"','id:"brief",label:"Check build"')
        replace('WorkerData','Draw a **lake poster** with a white boat and a red stripe.','Build failed with exit code 1.')
        replace('Automation','managerState:nil,','managerState:"settled",')
        replace('Automation','nextAt:next,','nextAt:1924943400,')
        replace('Automation','manager:"The Boss",managerId:"chief"','manager:"Lake studio",managerId:"lake"')
    if choice=='available':
        replace('Machines','available:false,isHome:false','available:true,isHome:false')
        replace('Machines','nil:"asleep"','nil:"ready"')
    if choice=='accounts':
        replace('Usage','accountLabel:"Lake studio",plan:nil','accountLabel:"art@example.org",accountNames:["Lake studio","Print shop"],plan:nil')
        replace('Backends','var agentAccounts: AgentAccounts? { nil }','''var agentAccounts: AgentAccounts? {
        .init(accounts: [.init(accountId:"Birch",program:"Birch",name:"Lake studio",isDefault:true),
                         .init(accountId:"print",program:"Birch",name:"Print shop",isDefault:false)])
    }''')
    if choice=='pair':
        # Feed the same wire format to both revisions. Only the newer
        # ConversationBody.Piece knows the optional caption key.
        replace('ReviewData','''Piece(piece:"image",text:nil,fileName:"Lake poster",storedFileId:"lake",mediaType:"image/svg+xml")''','''Self.picture("lake","Compare before"),Self.picture("dusk","Compare after")''')
        replace('ReviewData','    let pieces=[Piece(','''    private static func picture(_ key:String,_ caption:String)->Piece {
        let data=Data(#"{"piece":"image","fileName":"Lake","storedFileId":"\\#(key)","mediaType":"image/svg+xml","caption":"\\#(caption)"}"#.utf8)
        return try! APIClient.decoder().decode(Piece.self,from:data)
    }
    let pieces=[Piece(''')
        replace('Media','key.hasSuffix("/lake") ? .init() : nil','key.hasSuffix("/lake") ? .init() : (key.hasSuffix("/dusk") ? .init(image:UIImage(local:"dusk.svg")) : nil)')
    if choice=='busy':
        replace('Holders','var workingTickets:[Work]? {[]}', 'var workingTickets:[Work]? {[.init(parentKind:"chief",parentId:"chief",group:"agent")]}')
        replace('Holders','ticketStatus:"assigned",group:"assigned"','ticketStatus:"agent",group:"agent"')
        replace('Holders','assigned:true,agentState:"idle",conversationSignal:nil','assigned:false,agentState:"working",conversationSignal:.init(activity:.working,messageForOwner:false)')
        replace('Holders','pages:[.yours:.init(total:1,rows:[task])]', 'pages:[.agent:.init(total:1,rows:[task])]')
    if choice=='limited':
        replace('Usage','struct DemoDriver {let accentColor:String?}', 'struct DemoDriver {let accentColor:String?; var limited=false}')
        replace('Usage','.init(accentColor:"#4761a0")','.init(accentColor:"#4761a0", limited:key=="Cedar")')
        replace('Backends','var workerOnly:Bool {false}','var workerOnly:Bool {limited}')
        replace('Tasks','var drivers: [String]? { [] }','var drivers: [String]? { ["Birch","Cedar","Ember"] }')
        replace('Preview','case review, sealed,','case review, chooseProgram, sealed,')
        replace('Preview','case .review: ReviewStudy()', '''case .review: ReviewStudy()
                        case .chooseProgram: ConversationModelSheet(model:sampleModel,owner:.chief)''')
        replace('Preview','@State private var shelf', '''@State private var sampleModel = ConversationModel()
    @State private var shelf''')
        replace('Preview','NavigationLink("Settings", value: AppRoute.settings)', '''NavigationLink("Choose program", value: AppRoute.chooseProgram)
                    NavigationLink("Settings", value: AppRoute.settings)''')
    if choice=='livecard':
        replace('ThreadData','var persistenceOwner:ConversationOwner? {nil}', 'var persistenceOwner:ConversationOwner? {.chief}')
        replace('ThreadData','static var rows:[ConversationRow] {lines.enumerated().map { ConversationRow(id:"lake-\\($0.offset)",text:$0.element,own:$0.offset%2==0,note:nil) }}',r'''static var rows:[ConversationRow] {
        lines.enumerated().map { n,text in
            var row=ConversationRow(id:"lake-\(n)",text:text,own:n%2==0,note:nil)
            if MessagePageLink.isIn(text) {
                let piece=ConversationBody.Piece(piece:"text",text:text,fileName:nil)
                row.item=ConversationItem(kind:"agent_message",key:row.id,senderMessageId:nil,turnKey:nil,sourceSequence:1,body:nil)
                row.body=ConversationBody(kind:"agent_message",content:[piece],title:nil,detail:nil,state:nil,ending:nil,errorSummary:nil,refusalDetail:nil,reason:nil,questions:nil)
                row.pieces=[piece]
            }
            return row
        }
    }''')
        replace('ThreadData','The new lake poster is ready in Review.', 'Choose the lake color.\\n\\n[Colors.html](/api/conversation/conversations/demo/files/page_1_0)')
    if choice=='answer':
        replace('ReviewData','func waitingCard(_ id:String)->ReviewItem? { nil }','func waitingCard(_ id:String)->ReviewItem? {page.first}')
        replace('ReviewData','The lake poster is ready. Does the sky need more color?', 'Choose the lake color.\\n\\n[Colors.html](/api/conversation/conversations/demo/files/page_1_0)')

def theme_names(support,sources):
    # The internal rename changed type and modifier names together. Use the
    # matching spelling only in the support layer. No app input is rewritten.
    import re
    settings=next(sources.rglob('SettingsView.swift'),None)
    if not settings or not re.search(r'PanelsTheme|\.panels(?:NavigationTitle|Screen)\(',settings.read_text()):return False
    suffixes="""Appearance Markdown MarkdownMemo MarkdownTable MarkdownTextSize
        NavigationTypography Page ScaledFont Screen SectionTitle SelectableText
        SelectableTextWrapper TextSelectionKey Theme Timing UpdateAction UpdateCover
        UpdateStatus Card Message NavigationTitle Prompt Refreshable TextSelectionChanged""".split()
    aliases=re.compile(r'\b([rR])egularStaff('+'|'.join(suffixes)+r')\b')
    for f in (support/'Sources/Regular').glob('*.swift'):
        code=f.read_text()
        updated=aliases.sub(lambda m:('P' if m[1]=='R' else 'p')+'anels'+m[2],code)
        if code!=updated:f.write_text(updated)
    return True
