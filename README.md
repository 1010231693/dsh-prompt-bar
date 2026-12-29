# dsh-prompt-bar

[中文](README.zh.md)

Adds a native-looking icon button to the DSH session header: click it to see **every prompt you sent in the current session** — no more scrolling back — and click any row to jump straight to that prompt. Only your own prompts are listed; model answers and injected context are not. Works with any DSH client that shows the Web GUI.

## What you get

The button sits in the header utilities at the top right, immediately to the left of **会话面板** (Session panel) and **展开底部面板** (Toggle bottom panel). It is a 28×28 quote-icon button built from DSH's own `Button` / `Tooltip` primitives and the active theme's `--dsw-*` variables, so its size, radius, hover background, icon stroke and tooltip bubble match the native buttons beside it and follow light/dark themes automatically. While the popover is open the button keeps the native "pressed" tint.

Clicking it opens a dropdown card directly below the button (right edges aligned, clamped to stay inside the viewport):

- header **全部提问** ("All prompts") with a count badge;
- one row per prompt: ordinal, text (two lines max, ellipsis beyond), time · character count; a prompt still being sent shows "sending";
- rows whose text is truncated get a trailing expand button: click it to show the full prompt in place (the chevron turns into "collapse"), click again to fold it back; it never triggers a jump;
- hovering a truncated row floats a preview card beside the panel with that prompt's full text; move the pointer into the card to keep reading, and very long prompts scroll inside the preview card; rows already expanded are not previewed again;
- when there are many prompts the list scrolls vertically inside the card while the header and footer stay put;
- a copy button at the end of each row, revealed on hover: copies that prompt's raw text and briefly turns into a check mark;
- footer hint `Esc` to close, plus a note when the list is truncated;
- if reading the full history fails, a notice at the top says only the part already loaded by the page is shown, and why.

## Usage

| Action | Result |
| --- | --- |
| Click the quote-icon button in the session header | Open the "All prompts" card; the button stays lit while it is open |
| Click the same button again | Close |
| Click anywhere outside the card (message area, composer…) | Close |
| Press `Esc` | Close and return focus to the button |
| Click a row (anywhere but its copy button) | The card closes and the conversation jumps to that prompt, with a brief outline flash around it; if it is not in the loaded window yet, older history is paged in first ("Loading older messages…" shows under the button) |
| Hover a row and click its trailing copy icon | That prompt's raw text goes to the clipboard; the icon ticks to a check mark |
| Click the trailing expand icon on a row | Expand that prompt's full text in place, click again to collapse; only that row opens and nothing jumps |
| Hover a truncated row | A preview card floats beside the panel with the full text; move into it to scroll through long prompts, move away and it fades out |
| Scroll the wheel / trackpad over the list | With many prompts the list scrolls inside the card without scrolling the conversation behind it |
| Keyboard: `Tab` to a row, then `Enter` / `Space` | Jump to that prompt |

Only prompts **you** sent are listed: injected context, wake-up context, time context and compact checkpoints are excluded, as are older versions replaced by a later rewind/replace; rows are ordered oldest first. The button only appears on the **对话** (Chat) tab — switching to 轨迹 (Trace) or another view hides it. Everything stays local: no network requests, no telemetry.

## Installation

- In the plugin market (dshmarket), install `dsh-prompt-bar` with one click; or run `dsh plugin add dsh-prompt-bar`.
- **After installing, restart the whole DSH application.** `Ctrl+R` / `F5` only reloads the page; the client module graph is fixed when the web service starts, so without a restart the old code keeps running.
- Requires DSH `>=0.2.1-rc.1` (this version was verified on DSH Desktop `0.4.0-rc.1`; the UI relies on the `conversation.session.header.utilities` slot and on `Button` / `Tooltip` / icon components from `@deepseek-ai/dsh-client-ui-primitives/client`, falling back to a same-size native button using the same tokens and inline SVGs if they are unavailable).

## Known limitations

- **Prompts whose bodies were compacted away in old sessions may not be recoverable.** This is a DSH-side limit: in very long sessions, compaction prunes the bodies of very old messages out of the log the client can read. The card then lists only the prompts that can still be read and says the list is incomplete at the top; if the history API itself is unavailable it falls back to the window the page has already loaded.
- **Jumping hits the same boundary.** If a prompt's body was pruned by compaction and there is no rendered position left to point at, the plugin shows a short notice under the button instead of scrolling somewhere random.
- **A prompt that was just sent and not yet persisted** has no seq; clicking it only scrolls to the bottom of the chat flow, where it is.

## License

MIT
