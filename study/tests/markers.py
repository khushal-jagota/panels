"""Every substitute declaration must fail the gate if its warning disappears."""
import sys,tempfile,re
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import markers
count=0
with tempfile.TemporaryDirectory() as tmp:
    path=Path(tmp)/'Probe.swift'
    # Keep testing the names of removed views. A future fallback for any of
    # these must still fail validation when it loses its visible warning.
    retired = {"ConversationCredentialCard", "ReviewAskCard", "ReviewSummaryView",
               "ConnectionCard", "ConversationConnectionRow", "UnconfirmedBubble",
               "UndeliveredSign", "TicketActionsSheet", "ReviewProposalCard",
               "ConversationQueueTray", "ReviewReturnedCard", "ReviewLateAnswerCard",
               "AnswersTile", "TicketArtifactDecision", "FocusTextSlice", "ReviewerFaceView",
               "AgentAskForm", "ReviewMoveSheet", "StageReviewerSheet", "TicketDecisionDock",
               "TicketWorkerSetup", "PageBlocks", "CommandApprovalStep", "LiveHTMLPart",
               "ConversationFiledProposal", "ConversationFileTile", "ArtifactWebView",
               "ProposalCardView", "ConversationMediaViewer", "PageSaveFailure",
               "ArtifactListView", "ArtifactShareSheet", "StartingBranchSheet",
               "ArtifactSystemPreview", "ArtifactURLShareSheet", "AttachmentMenu",
               "ScreenTextEntryScope", "AfterSidebarClose", "ReviewStrip", "PictureStrip"}
    names = [name for folder in (Path("study/browser/Sources/Regular"),Path("study/isolation"))
             for name in markers.validate(folder)]
    for name in names + sorted(retired.difference(names)):
        path.write_text('func '+name+'() -> some View { EmptyView() }')
        try: markers.validate(path.parent)
        except ValueError as error:
            assert name in str(error)
            count+=1
        else:raise AssertionError(name)
        path.write_text('struct '+name+': View { var body:some View { Unsupported("'+name+'") } }')
        assert markers.validate(path.parent)==[name]
assert count>40
print(count,'substitute declaration tests passed')
