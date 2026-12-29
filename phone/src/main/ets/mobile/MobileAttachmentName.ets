import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { fileArtwork } from './MobileFileArtwork';
import { maskedDisplay, needsMask } from './MobileSecretDisplay';
import { MobileSheetActions } from './MobileSheetActions';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';

/** Never turn a path, truncated label or input control into an actionable filename. */
function attachmentNameLeaf(name: string): boolean {
  return name.length > 0 && name.length <= 1024 && name.trim() === name && name !== '.' && name !== '..' &&
    !name.endsWith('…') && !/[\\/:?#\x00-\x1F\x7F-\x9F\u061C\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFFC]/.test(name) &&
    !/[\uE100-\uE11D]|@\[|base64,|%(?:25)*(?:2f|5c|3a|00|0a|0d)/i.test(name) &&
    !/^[A-Za-z0-9+_-]{48,}={0,2}$/.test(name);
}

export function attachmentNameSafe(name: string): boolean {
  return attachmentNameLeaf(name) && !needsMask(name) &&
    !/^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|id_(?:rsa|ed25519|ecdsa|dsa)$)|\.(?:key|pem|p12|pfx|jks)$/i.test(name);
}

@Component
export struct MobileAttachmentName {
  @Prop name: string = '';
  @Prop canInsert: boolean = false;
  onCopy: () => void = (): void => {};
  onInsert: () => void = (): void => {};

  private displayName(): ResourceStr {
    if (attachmentNameSafe(this.name)) { return this.name; }
    if (attachmentNameLeaf(this.name) && needsMask(this.name)) { return maskedDisplay(this.name); }
    return $r('app.string.mobile_attachment_name_hidden');
  }

  build() {
    Column({ space: 14 }) {
      Scroll() {
        Column({ space: 12 }) {
          Row({ space: 13 }) {
            Image(fileArtwork(attachmentNameSafe(this.name) ? this.name : ''))
              .width(36).height(36).objectFit(ImageFit.Contain)
            Text(this.displayName())
              .fontSize(16).lineHeight(23).fontWeight(FontWeight.Medium)
              .fontColor(Light.TEXT).wordBreak(WordBreak.BREAK_ALL)
              .layoutWeight(1).copyOption(CopyOptions.None)
          }.width('100%').alignItems(VerticalAlign.Center)
          if (!attachmentNameSafe(this.name)) {
            Text($r('app.string.mobile_attachment_name_restricted'))
              .fontSize(13).fontColor(Light.TEXT_SECONDARY).textAlign(TextAlign.Center)
          }
        }.width('100%').padding({ left: 8, right: 8, top: 4, bottom: 4 })
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
      if (attachmentNameSafe(this.name)) {
        MobileSheetActions({ actionHeight: 46 }) {
          Row({ space: 10 }) {
            Button($r('app.string.mobile_attachment_name_copy')).layoutWeight(1).height(46).fontSize(15)
              .fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .onClick((): void => {
                if (attachmentNameSafe(this.name)) { this.onCopy(); }
              })
            Button($r('app.string.mobile_attachment_name_insert')).layoutWeight(1).height(46).fontSize(15)
              .fontWeight(FontWeight.Medium).fontColor(immersiveMaterialSupported() ? Color.White : Light.ON_ACCENT)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.canInsert)
              .onClick((): void => {
                if (this.canInsert && attachmentNameSafe(this.name)) { this.onInsert(); }
              })
          }.width('100%')
        }
      }
    }.layoutWeight(1).width('100%').padding({ left: 16, right: 16, bottom: 16 })
  }
}
