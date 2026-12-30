"""Offline variants. Only the preview's sample inputs change."""
def prepare(support,choice):
    def replace(name,old,new):
        path=support/'Sources/Regular'/(name+'.swift')
        content=path.read_text()
        if content.count(old)!=1:raise ValueError('Missing fixture input in '+name)
        path.write_text(content.replace(old,new))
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
        replace('Media','let image=UIImage(local:"lake.svg"), size=','var image=UIImage(local:"lake.svg"), size=')
        replace('Media','key.hasSuffix("/lake") ? .init() : nil','key.hasSuffix("/lake") ? .init() : (key.hasSuffix("/dusk") ? .init(image:UIImage(local:"dusk.svg")) : nil)')
