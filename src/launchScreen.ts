import { Capacitor, registerPlugin, SystemBars, SystemBarType, SystemBarsStyle } from '@capacitor/core'

type LaunchScreenPlugin = {
  hide: () => Promise<void>
}

type LegacySplashScreenPlugin = {
  hide: (options?: { fadeOutDuration?: number }) => Promise<void>
}

const launchScreen = registerPlugin<LaunchScreenPlugin>('LaunchScreen')
const legacySplashScreen = registerPlugin<LegacySplashScreenPlugin>('SplashScreen')

// New APKs use the correctly timed native controller. The fallback prevents an auto-updated web
// bundle from trapping someone behind the splash on an older APK that only has Capacitor's plugin.
export async function hideLaunchScreen(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return

  // The app background stays dark even when Android uses a light system theme.
  if (Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('SystemBars')) {
    void SystemBars.setStyle({ bar: SystemBarType.StatusBar, style: SystemBarsStyle.Dark }).catch(() => undefined)
  }

  try {
    await launchScreen.hide()
  } catch {
    await legacySplashScreen.hide({ fadeOutDuration: 0 }).catch(() => undefined)
  }
}
