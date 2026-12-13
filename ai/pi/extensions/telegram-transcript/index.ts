import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

// @llblab/pi-telegram 0.60 puts its transport marker in the prompt body.
// Rewrite only the transcript view; Pi and the Telegram extension keep the original message.
const telegramPrefix = /^\[telegram\](?=$|[ \n])/u
const injectedTime =
  /\n\n\[time\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [\w+/-]+$/u

export const renderTelegramUserMarkdown = (markdown: string): string =>
  telegramPrefix.test(markdown)
    ? markdown.replace(telegramPrefix, "✈︎").replace(injectedTime, "")
    : markdown

export default (pi: ExtensionAPI): void => {
  pi.registerMarkdownTransformer(renderTelegramUserMarkdown, {
    messageTypes: ["user"],
  })
}
