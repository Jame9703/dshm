/** System immersive controls need a horizontal bottom TabBar host on API 26.
 * Keep the native buttons, keyboard inputs and their state in the owning panel.
 */
import { HdsTabs } from '@kit.UIDesignKit';
import { immersiveMaterialSupported } from 'platform';

@Component
export struct MobileSheetActions {
  @Prop actionHeight: number = 44;
  @BuilderParam content: () => void;

  @Builder
  ActionTab() {
    Column() {
      this.content()
    }
    .width('100%')
    .height('100%')
    .padding({ left: 4, right: 4 })
    .justifyContent(FlexAlign.Center)
  }

  build() {
    if (immersiveMaterialSupported()) {
      HdsTabs() {
        TabContent() {
        }
        .tabBar(this.ActionTab())
      }
      .width('100%')
      .height(this.actionHeight + 12)
      .vertical(false)
      .scrollable(false)
      .barPosition(BarPosition.End)
      .barHeight(this.actionHeight + 12)
      .barBackgroundColor(Color.Transparent)
      .barBackgroundBlurStyle(BlurStyle.NONE)
      .focusOnTouch(false)
    } else {
      this.content()
    }
  }
}
