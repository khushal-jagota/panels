"""Offline variants. Only the preview's sample inputs change."""
def prepare(support,choice):
    def replace(name,old,new):
        path=support/'Sources/Regular'/(name+'.swift')
        content=path.read_text()
        if content.count(old)!=1:raise ValueError('Missing fixture input in '+name)
        path.write_text(content.replace(old,new))
    if choice=='failures':
        replace('WorkerData','"method":"approved"','"method":"failed"')
        replace('WorkerData','id:"brief",label:"Brief"','id:"brief",label:"Check build"')
        path=support/'Sources/Regular/WorkerData.swift'
        path.write_text(path.read_text().replace('Draw a **lake poster** with a white boat and a red stripe.','Build failed with exit code 1.'))
        replace('Automation','managerState:nil,','managerState:"settled",')
        replace('Automation','nextAt:next,','nextAt:1924943400,')
        replace('Automation','manager:"The Boss",managerId:"chief"','manager:"Lake studio",managerId:"lake"')
    if choice=='available':
        replace('Machines','available:false,isHome:false','available:true,isHome:false')
        replace('Machines','nil:"asleep"','nil:"ready"')
    if choice=='accounts':
        replace('Usage','accountLabel:"Lake studio",plan:nil','accountLabel:"art@example.org",accountNames:["Lake studio","Print shop"],plan:nil')
        replace('ReviewData','@MainActor extension ResourceOwner {','''@MainActor extension ResourceOwner {
    func handle(_ key:ResourceRegistration<AgentAccounts>)->ResourceHandle<AgentAccounts> {
        .init(value:.init(accounts:[.init(accountId:"Birch",program:"Birch",name:"Lake studio",isDefault:true),
                                    .init(accountId:"print",program:"Birch",name:"Print shop",isDefault:false)]),resourceKey:key.key)
    }''')
    if choice=='pair':
        replace('ReviewData','let pictures=[["piece":"image","fileName":"Lake poster","storedFileId":"lake","mediaType":"image/svg+xml"]]', 'let pictures=[["piece":"image","fileName":"Lake","storedFileId":"lake","mediaType":"image/svg+xml","caption":"Compare before"],["piece":"image","fileName":"Lake","storedFileId":"dusk","mediaType":"image/svg+xml","caption":"Compare after"]]')
    if choice=='busy':
        replace('Services','workingTickets:[]','workingTickets:[.init(group:"agent",id:"poster",parentKind:"chief",parentId:"chief",machineId:"studio",locale:"vps")]')
        replace('Services','runningConversations:0','runningConversations:1')
        replace('Holders','ticketStatus:"assigned",group:"assigned"','ticketStatus:"agent",group:"agent"')
        replace('Holders','assigned:true,agentState:"idle",conversationSignal:nil','assigned:false,agentState:"working",conversationSignal:.init(activity:.working,messageForOwner:false)')
        replace('Holders','pages=[.yours:.init(total:1,tickets:[task],next:nil)]', 'pages=[.agent:.init(total:1,tickets:[task],next:nil)]')
    if choice=='limited':
        replace('ReviewData','workerOnly:false','workerOnly:$0=="Cedar"')
        replace('Preview','@State private var shelf', '''@State private var sampleModel = ConversationModel()
    @State private var shelf''')
        replace('Preview','NavigationLink("Settings", value: AppRoute.settings)', '''NavigationLink("Choose program") { ConversationModelSheet(model:sampleModel,owner:.chief) }
                    NavigationLink("Settings", value: AppRoute.settings)''')
    if choice=='livecard':
        replace('ThreadData','The new lake poster is ready in Review.', 'Choose the lake color.\\n\\n[Colors.html](/api/conversation/conversations/demo/files/page_18_0)')
    if choice=='answer':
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
