/**
 * 已答题只读回显卡片（对齐 .52 QuestionReplyView / question-reply.ts）。
 * 单题直接展示，多题默认折叠为一行摘要并可展开逐题查看；
 * 回答仅按纯文本回显与复制，不发请求、不解析 Markdown，也不执行其中的任何内容。
 */
import type { AnsweredQuestion } from 'appstate';
import { localizedOr } from 'platform';
import { Light, RADIUS_TILE } from './MobileTheme';
import { copyMobileText } from './MarkdownView';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

function answerValues(item: AnsweredQuestion): string[] {
  const values: string[] = [];
  for (let i: number = 0; i < item.values.length; i++) {
    const value: string = item.values[i];
    if (value.trim().length > 0) {
      values.push(value);
    }
  }
  return values;
}

function hasHeader(item: AnsweredQuestion): boolean {
  return item.header.length > 0 && item.header !== item.question;
}

function headingOf(item: AnsweredQuestion): string {
  if (hasHeader(item)) {
    return item.header + ' — ' + item.question;
  }
  return item.question;
}

function clockLabel(at: number): string {
  if (!(at > 0)) {
    return '';
  }
  const date: Date = new Date(at);
  const hour: number = date.getHours();
  const minute: number = date.getMinutes();
  const hourText: string = hour < 10 ? '0' + hour : hour.toString();
  const minuteText: string = minute < 10 ? '0' + minute : minute.toString();
  return hourText + ':' + minuteText;
}

@Component
export struct MobileQuestionReply {
  @Prop questions: AnsweredQuestion[];
  @Prop at: number = 0;
  @State private expanded: boolean = false;

  private multi(): boolean {
    return this.questions.length > 1;
  }

  private showAll(): boolean {
    return !this.multi() || this.expanded;
  }

  private toggleExpanded(): void {
    if (this.multi()) {
      this.expanded = !this.expanded;
    }
  }

  private skippedLabel(): string {
    return localizedOr(getContext(this), $r('app.string.mobile_question_reply_skipped'), '已跳过');
  }

  private answerLabel(): string {
    return localizedOr(getContext(this), $r('app.string.mobile_question_reply_answer_label'), '回答：');
  }

  private answeredCount(): number {
    let count: number = 0;
    for (let i: number = 0; i < this.questions.length; i++) {
      if (answerValues(this.questions[i]).length > 0) {
        count++;
      }
    }
    return count;
  }

  private skippedCount(): number {
    return this.questions.length - this.answeredCount();
  }

  private itemText(item: AnsweredQuestion): string {
    const values: string[] = answerValues(item);
    const answer: string = values.length === 0 ? this.skippedLabel()
      : this.answerLabel() + values.join(', ');
    return headingOf(item) + '\n' + answer;
  }

  private groupText(): string {
    const blocks: string[] = [];
    for (let i: number = 0; i < this.questions.length; i++) {
      blocks.push(this.itemText(this.questions[i]));
    }
    return blocks.join('\n\n');
  }

  @Builder
  CopyGroupButton() {
    Button({ type: ButtonType.Circle }) {
      WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 16, color: Light.TEXT_SECONDARY })
    }
    .width(36)
    .height(36)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityText(this.multi() ? $r('app.string.mobile_question_reply_copy_group_aria')
      : $r('app.string.mobile_question_reply_copy'))
    .onClick((): void => { copyMobileText(this.getUIContext(), this.groupText()); })
  }

  @Builder
  CopyItemButton(item: AnsweredQuestion) {
    Button({ type: ButtonType.Circle }) {
      WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 15, color: Light.TEXT_SECONDARY })
    }
    .width(32)
    .height(32)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityText($r('app.string.mobile_question_reply_copy_item_aria'))
    .onClick((): void => { copyMobileText(this.getUIContext(), this.itemText(item)); })
  }

  @Builder
  Header() {
    Row({ space: 4 }) {
      if (this.multi()) {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle'))
            .fontSize(17)
            .fontColor([Light.ACCENT])
          if (this.answeredCount() === 0) {
            Text($r('app.string.mobile_question_reply_skipped_count', this.skippedCount()))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.ACCENT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          } else if (this.skippedCount() > 0) {
            Text($r('app.string.mobile_question_reply_mixed', this.answeredCount(), this.skippedCount()))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.ACCENT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          } else {
            Text($r('app.string.mobile_question_reply_count', this.questions.length))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.ACCENT)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }
          SymbolGlyph($r('sys.symbol.chevron_down'))
            .fontSize(13)
            .fontColor([Light.TEXT_SECONDARY])
            .rotate({ angle: this.expanded ? 180 : 0 })
        }
        .layoutWeight(1)
        .constraintSize({ minHeight: 36 })
        .alignItems(VerticalAlign.Center)
        .stateStyles({ pressed: { .opacity(0.65) } })
        .accessibilityText(this.expanded ? $r('app.string.mobile_question_reply_collapse')
          : $r('app.string.mobile_question_reply_expand'))
        .onClick((): void => { this.toggleExpanded(); })
      } else {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle'))
            .fontSize(17)
            .fontColor([Light.ACCENT])
          Text(this.answeredCount() === 0 ? $r('app.string.mobile_question_reply_skipped')
            : $r('app.string.mobile_question_reply_answered'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.ACCENT)
            .maxLines(1)
        }
        .layoutWeight(1)
        .constraintSize({ minHeight: 36 })
        .alignItems(VerticalAlign.Center)
      }
      if (clockLabel(this.at).length > 0) {
        Text(clockLabel(this.at))
          .fontSize(12)
          .fontColor(Light.TEXT_TERTIARY)
          .maxLines(1)
      }
      this.CopyGroupButton()
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  AnswerList(item: AnsweredQuestion) {
    if (answerValues(item).length === 0) {
      Text($r('app.string.mobile_question_reply_skipped'))
        .fontSize(13)
        .fontColor(Light.TEXT_TERTIARY)
        .width('100%')
    } else {
      Column({ space: 5 }) {
        ForEach(answerValues(item), (value: string, index: number) => {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(14)
              .fontColor([Light.ACCENT])
              .margin({ top: 3 })
            Text(value)
              .fontSize(14)
              .lineHeight(21)
              .fontColor(Light.TEXT)
              .layoutWeight(1)
              .wordBreak(WordBreak.BREAK_ALL)
              .copyOption(CopyOptions.LocalDevice)
          }
          .width('100%')
          .alignItems(VerticalAlign.Top)
        }, (value: string, index: number): string => JSON.stringify([item.id, index, value]))
      }
      .width('100%')
    }
  }

  @Builder
  QuestionBlock(item: AnsweredQuestion, showItemCopy: boolean) {
    Column({ space: 7 }) {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          if (hasHeader(item)) {
            Text(item.header)
              .fontSize(12)
              .lineHeight(17)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.TEXT_SECONDARY)
              .width('100%')
              .wordBreak(WordBreak.BREAK_ALL)
          }
          Text(item.question)
            .fontSize(15)
            .lineHeight(22)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .width('100%')
            .wordBreak(WordBreak.BREAK_ALL)
            .copyOption(CopyOptions.LocalDevice)
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        if (showItemCopy) {
          this.CopyItemButton(item)
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      this.AnswerList(item)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      if (this.questions.length === 0) {
        Text($r('app.string.mobile_question_reply_empty'))
          .fontSize(13)
          .lineHeight(18)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 2, right: 8, top: 9, bottom: 9 })
      } else {
        this.Header()
        if (this.showAll()) {
          Column() {
            ForEach(this.questions, (item: AnsweredQuestion, index: number) => {
              if (index > 0) {
                Divider()
                  .strokeWidth(0.5)
                  .color(Light.DIVIDER)
                  .margin({ top: 10, bottom: 10 })
              }
              this.QuestionBlock(item, this.multi())
            }, (item: AnsweredQuestion, index: number): string =>
              JSON.stringify([item.id, index, item.header, item.question, item.values]))
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .margin({ top: 6 })
          .padding({ left: 2, right: 6, bottom: 4 })
        }
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 4, top: 8, bottom: 8 })
    .borderRadius(RADIUS_TILE)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.TILE_BORDER })
  }
}