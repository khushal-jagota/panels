"""Count explicit UIKit and Core Animation entry points in the production list."""
import re,csv,collections
from pathlib import Path
src=Path('ios/Panels/Features/Conversation/Views/ConversationThreadList.swift')
code=[line.split('//')[0] for line in src.read_text().splitlines()]
groups={
'Data source':'UICollectionViewDiffableDataSource NSDiffableDataSourceSnapshot appendSections appendItems reconfigureItems snapshot itemIdentifiers applySnapshotUsingReloadData apply',
'Cells':'CellRegistration dequeueConfiguredReusableCell UIHostingConfiguration margins minSize contentConfiguration backgroundConfiguration visibleCells cellForItem prepareForReuse preferredLayoutAttributesFitting contentView systemLayoutSizeFitting',
'Layout':'prepare collectionViewContentSize layoutAttributesForElements layoutAttributesForItem UICollectionViewLayoutAttributes IndexPath shouldInvalidateLayout invalidationContext targetContentOffset initialLayoutAttributesForAppearingItem finalLayoutAttributesForDisappearingItem invalidateLayout layoutIfNeeded contentOffsetAdjustment alpha copy',
'Scroll':'delegate alwaysBounceVertical keyboardDismissMode contentInsetAdjustmentBehavior allowsSelection contentInset adjustedContentInset contentOffset contentSize setContentOffset isTracking scrollViewDidScroll scrollViewWillBeginDragging scrollViewShouldScrollToTop scrollViewDidScrollToTop scrollViewDidEndDragging scrollViewDidEndDecelerating scrollViewDidEndScrollingAnimation',
'View and touch':'layoutSubviews backgroundColor accessibilityIdentifier window bounds frame mask subviews superview isFirstResponder isEditable convert hitTest UITapGestureRecognizer addGestureRecognizer cancelsTouchesInView location isUserInteractionEnabled insertSubview removeFromSuperview snapshotView',
'Animation':'layer animate inheritedAnimationDuration performWithoutAnimation animationKeys animation isAdditive keyPath presentation removeAllAnimations add CADisplayLink CACurrentMediaTime targetTimestamp invalidate'
}
counts=collections.Counter()
with Path('../artifacts/collection-api.csv').open('w') as stream:
    writer=csv.writer(stream)
    writer.writerow(['Surface','API','Source lines','Sites'])
    for group,names in groups.items():
        for name in names.split():
            pattern=r'\b'+name+r'\b'
            if name in ['apply','snapshot','frame','prepare','copy','add','location','invalidate','animation']:
                pattern={'apply':r'dataSource\.apply\(','snapshot':r'dataSource\.snapshot\(','frame':r'(?:picture|shown|cell|attributes|preferred|original)\.frame\b','prepare':r'override func prepare\(','copy':r'attributes\.copy\(','add':r'(?:layer|link)\.add\(','location':r'tap\.location\(','invalidate':r'returnLink\?\.invalidate\(','animation':r'below\.animation\('}[name]
            matches=[i for i,line in enumerate(code,1) for _ in re.finditer(pattern,line)]
            assert matches,name
            writer.writerow([group,name,' '.join(map(str,matches)),len(matches)])
            counts[group]+=1
print(counts,sum(counts.values()))
