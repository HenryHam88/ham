/** 窄屏或触屏用手机版引导，否则用桌面原版。 */
import * as React from 'react'
import { OnboardingView as DesktopOnboardingView } from '../../../electron/src/renderer/components/onboarding/OnboardingView.tsx'
import { MobileOnboardingView } from './MobileOnboardingView'

type Props = React.ComponentProps<typeof DesktopOnboardingView>

export function OnboardingView(props: Props): React.ReactElement {
  const mobile = window.innerWidth < 1024 || window.matchMedia?.('(pointer: coarse)').matches
  return mobile ? <MobileOnboardingView {...props} /> : <DesktopOnboardingView {...props} />
}
