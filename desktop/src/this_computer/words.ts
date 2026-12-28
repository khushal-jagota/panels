// Both the packaged setup and the screens from the home use the same labels.
export function desktopWords(linux: boolean) {
  return linux ? {
    computer: 'computer',
    updateApp: 'app on this computer',
    account: 'Linux',
    app: 'desktop',
    tailscalePage: 'https://tailscale.com/download/linux',
    notifications: 'Regular Staff keeps working when the app closes. This computer gets alerts only while the app is open. System settings control banners and sounds.',
  } : {
    computer: 'Mac',
    updateApp: 'Mac app',
    account: 'macOS',
    app: 'Mac',
    tailscalePage: 'macappstore://apps.apple.com/app/id1475387142',
    notifications: 'This Mac gets the notifications chosen below while the Regular Staff app runs, also with its window closed. macOS Settings control banners and sounds.',
  };
}
