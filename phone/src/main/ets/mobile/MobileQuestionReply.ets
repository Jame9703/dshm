/**
 * 已答题回执与只读详情（对齐 .52 QuestionReplyView / question-reply.ts）。
 * 会话历史里折叠为单行摘要，点击通过 onOpen 交给 Shell 打开详情浮窗；
 * detail 为 true 时在详情浮窗内不带重复标题地逐题展示题干、回答与跳过状态；
 * 回答仅按纯文本回显与复制，不发请求、不解析 Markdown，也不执行其中的任何内容。
 */
import type { AnsweredQuestion } from 'appstate';
import { localizedOr } from 'platform';
import { Light, RADIUS_TILE } from './MobileTheme';
import { copyMobileText } from './MarkdownView';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

const REPLY_COPY_ANSWER_LABEL: string = '回答：';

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

function replyBlockText(item: AnsweredQuestion, skipped: string): string {
  const values: string[] = answerValues(item);
  const answer: string = values.length === 0 ? skipped
    : REPLY_COPY_ANSWER_LABEL + values.join(', ');
  return headingOf(item) + '\n' + answer;
}

/** 汇总整组问答为剪贴板纯文本：保留题头、题干、空行分隔与原有回答格式。 */
export function replyCopyText(questions: AnsweredQuestion[], skipped: string): string {
  const blocks: string[] = [];
  for (let i: number = 0; i < questions.length; i++) {
    blocks.push(replyBlockText(questions[i], skipped));
  }
  return blocks.join('\n\n');
}

@Component
export struct MobileQuestionReply {
  @Prop questions: AnsweredQuestion[];
  @Prop at: number = 0;
  @Prop detail: boolean = false;
  onOpen: () => void = (): void => {};

  private multi(): boolean {
    return this.questions.length > 1;
  }

  private skippedLabel(): string {
    return localizedOr(getContext(this), $r('app.string.mobile_question_reply_skipped'), '已跳过');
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
    .onClick((): void => { copyMobileText(this.getUIContext(), replyCopyText([item], this.skippedLabel())); })
  }

  @Builder
  SummaryRow() {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.checkmark_circle'))
        .fontSize(17)
        .fontColor([Light.ACCENT])
      if (this.answeredCount() === 0) {
        Text(this.multi() ? $r('app.string.mobile_question_reply_skipped_count', this.skippedCount())
          : $r('app.string.mobile_question_reply_skipped'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      } else if (this.multi() && this.skippedCount() > 0) {
        Text($r('app.string.mobile_question_reply_mixed', this.answeredCount(), this.skippedCount()))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      } else if (this.multi()) {
        Text($r('app.string.mobile_question_reply_count', this.questions.length))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      } else {
        Text($r('app.string.mobile_question_reply_answered'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.ACCENT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(13)
        .fontColor([Light.TEXT_SECONDARY])
    }
    .width('100%')
    .constraintSize({ minHeight: 36 })
    .alignItems(VerticalAlign.Center)
    .stateStyles({ pressed: { .opacity(0.65) } })
    .accessibilityGroup(true)
    .accessibilityText($r('app.string.mobile_question_reply_expand'))
    .onClick((): void => { this.onOpen(); })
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

  @Builder
  DetailBody() {
    Column() {
      if (this.questions.length === 0) {
        Text($r('app.string.mobile_question_reply_empty'))
          .fontSize(13)
          .lineHeight(18)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 2, right: 8, top: 9, bottom: 9 })
      } else {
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
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      if (this.detail) {
        this.DetailBody()
      } else if (this.questions.length === 0) {
        Text($r('app.string.mobile_question_reply_empty'))
          .fontSize(13)
          .lineHeight(18)
          .fontColor(Light.TEXT_TERTIARY)
          .width('100%')
          .padding({ left: 2, right: 8, top: 9, bottom: 9 })
      } else {
        this.SummaryRow()
      }
    }
    .width('100%')
    .constraintSize({ minHeight: this.detail ? 0 : 52 })
    .alignItems(HorizontalAlign.Start)
    .padding({
      left: this.detail ? 2 : 12,
      right: this.detail ? 2 : 4,
      top: this.detail ? 2 : 8,
      bottom: this.detail ? 2 : 8
    })
    .borderRadius(this.detail ? 0 : RADIUS_TILE)
    .backgroundColor(this.detail ? Color.Transparent : Light.SURFACE)
    .border({ width: this.detail ? 0 : 0.5, color: Light.TILE_BORDER })
  }
}