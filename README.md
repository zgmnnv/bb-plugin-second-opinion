# Second Opinion

**Version 0.5.1** · [По-русски](README.ru.md) · [Changelog](CHANGELOG.md)

A second model checks the answer before you rely on it. Smart decides on your machine whether that check is worth a model call, so ordinary chat does not spend a review.

The interface of the plugin is in Russian. This page is the English guide. The same guide in Russian is [README.ru.md](README.ru.md). The catalog shows one short English sentence, because bb stores `bb.description` as a single string. The Russian sentence is in the Russian guide.

## Version 0.5.1

The reviewer can be a model of the same provider. Autoreview, to the right of that model, returns the result to the original thread once. A service turn does not start a second review and does not drop a request that was already accepted. When one turn contains both, the review uses the human request.

Reviews are named after the task. `/review` and `/ревью` work at the start or the end of a message. History and the skip reason open beside the model list. The reviewer returns every finding. Any file change that bb recorded in the thread starts a review, including Markdown skills and rules.

This version is published as tag `v0.5.1`. The bb catalog reads it from that tag. The same note is in [CHANGELOG.md](CHANGELOG.md) and [CHANGELOG.ru.md](CHANGELOG.ru.md).

## What you get

- A review in a child thread after the main answer is finished. The reviewer can be another model of the same provider.
- Smart scoring on your machine for code, pull requests, research, and technical choices.
- A review as soon as bb records one changed file, including `.md`, styles, and images.
- Custom weights and a threshold when you want a different bar.
- `/review` or `/ревью` at either end of a message for one forced review. «Отправить с ревью» and «Без ревью» do the same for the current draft.
- A task title on the review thread, local history, a token estimate, and optional statistics that stay off until you allow them.

Requires bb 0.52 or newer. The reviewer needs `accept-edits` and can be another model of the same provider. Provider charges apply to a review. The local decision itself does not call a model.

## Install

```sh
git clone https://github.com/zgmnnv/bb-plugin-second-opinion.git
cd bb-plugin-second-opinion
npm ci --ignore-scripts
bb plugin build .
bb plugin install .
```

## Start

Review is off until you choose a model. Open **review model** next to the main model, or through «+» on a narrow bar. Pick a provider, a model, and a mode, then press «Сохранить». Autoreview sits to the right of that model. A check mark shows while it is on. Until it is on, a review starts only from `/review`, `/ревью`, or «Отправить с ревью». A saved choice with no such field still reviews on its own. You can do this before typing. The button then shows the provider icon and the model name. Close the menu without saving to keep the previous choice. Saving does not send a message. «Выкл.» and «Отключить» stop new reviews. A review that already started keeps running.

In a new chat the choice stays in the window for that project and draft. After a reload, choose it again before the first send. Send the first request with Enter or the main send button. The plugin attaches the choice to that request, and bb stores it for the created thread. The choice stays if the main provider is the review provider. For a scheduled or other special first send, set the review after the thread exists.

«Глубина» lists the reasoning levels bb reports for the selected model. «Авто» leaves the level to the provider. Changing the model clears the depth. If a level you picked is no longer available, the plugin shows a skip reason and does not start a different configuration. Depth can change cost and time.

When a free chat already has a reviewer and you have typed a message, open **review model**. «Отправить с ревью» and «Без ревью» send only that request with a one-off choice. A normal send follows the chat rules. `/review` and `/ревью` count only at the start or at the end of the message. `+ревью`, `-ревью`, and phrases such as «без ревью» do not change the decision.

## Smart

With a review model selected, Smart scores the task, the final answer, and the bb events it can see. A short «делай» or «продолжай» looks back through the last four segments for the earlier task. A score of **3 or more** starts a review. There is no daily quota. Each criterion is counted once.

| Criterion | Points | Example |
|---|---:|---|
| Pull-request or diff review | 3 | Ask to find defects in a specific change |
| Research for a decision | 3 | Compare library licenses before adopting one |
| A choice with constraints | 2 | Pick a database for a given load and budget |
| Data, access, or release | 3 | Change authorization, a migration, or a deployment |
| A failed test or build | 3 | The answer reports a failed test, or bb recorded a failed check command |
| A code change | 2 | Source edits, an implementation write-up, or a code block of 100 characters or more |
| A technical decision | 2 | An architecture argument of 220 characters or more |
| A task to change or evaluate | 1 | «Реализуй», «сравни», «проверь» |
| Size of the edit | 1 | bb recorded two files or 30 changed lines. One changed file, including `.md`, already starts a review |
| A gap in the check | 1 | The code or the decision could not be checked |

Short clarifications with no edits and no failures are skipped. Cosmetic wording with no recorded file does not start a review. Any completed file change in the thread does, including skills and rules in `.md`, styles, and images. File events come from the bb thread. An edit made outside that thread is invisible to the plugin. The plugin does not judge the quality of an edit from the fact that a file changed.

Only the highest weight among the first three criteria enters the score. When several tasks overlap, the brief is chosen in this order: pull request, research, selection. A weight of zero turns that automatic scenario off. The plugin skips a repeat of the last successful or in-progress review of the same materials, model, and reasoning depth. Service messages and child threads do not start the chain.

## What the reviewer receives

After the task finishes, the plugin picks one scenario.

- **An ordinary check** receives the task and the main model's answer.
- **A pull-request review** receives the task and a fragment of the change. Paste a unified diff, or use a Markdown block marked diff or patch. The plugin can also take such a block from the answer. It does not load a pull request by number or URL, and it does not compare revisions with Git.
- **Research** receives the task and excerpts. Put a URL and a direct quotation, in quotes or a Markdown block, in the same paragraph. If the request has none, the plugin looks for pairs in the answer. The reviewer judges the text it was given. It does not check that a quotation is genuine or open the links.
- **A decision** receives the original task with its constraints.

In the last three cases the plugin leaves the main model's final verdict out of the brief. The choice of excerpts and code fragments can change the reviewer's opinion. Without a diff or quotations, the automatic check is skipped. A one-off forced review is then limited to the logic of the answer.

## Custom

Settings open to the side. In a narrow window they take the place of the model list. Press «Сохранить» while the settings are open. The close icon on the side panel, and «Модели» in a narrow window, return to the model list. Edits stay in the draft until you save or close the menu. The starting values match Smart. Weights run from 0 to 5, and the threshold from 1 to 35. A weight of zero disables that criterion. If every weight is zero, only an explicit review request remains. The «Объём» tab sets size limits. «Условия» sets context and filters. «Сбросить к Smart» restores the defaults. Changes apply after you save.

## Cost and results

The score does not call a model. A review creates a visible child thread with the chosen provider in the same working folder. Its title is the kind of work and a short phrase from the task, without the model name. The labels are «PR», «Исследование», «Выбор», «Код», «Архитектура», and «Проверка». The plugin sends up to 1,400 characters of the task and 3,400 characters of the answer. On a follow-up, the earlier wording shares the task budget. For an independent check, excerpts or the change replace the answer inside the same budget. A decision may send up to 4,800 characters of the task. When the plugin shortens text, it keeps the beginning, the end, and important conditions from the middle when it can, and it marks the context as incomplete. The full dialogue, files, and attachments are not forwarded. A filter for some key formats stops a send that looks like a secret. It does not guarantee that every secret is caught. The reviewer is asked to list every finding, with no cap on the number, and to work without tools. That is an instruction, not a hard limit on the answer. The agent still receives bb's system context. `accept-edits` can write files. Account for the provider's access to the folder and for the API cost.

With Autoreview on, bb returns the review to the original thread and starts another turn of the main model, which decides what to do with the findings. That turn does not start another review. bb's notice is not a human request, so the models do not call each other in a loop. The next review waits for a new message from the person. With Autoreview off, that turn does not start. The draft control «Сопоставить выводы · в черновик» is only inside the decision row of **review model**, and only while the composer is empty. It asks the main model not to change anything. The decision status is on the request row. bb notifications can also cause extra calls when a review is blocked or fails.

The counter uses the latest cumulative `tokenUsage.total` from the child thread. During a review those numbers are partial. Cache is shown separately and is not added to the total. If the provider sends no usage, the cost is unknown. The main model's usage and the money price are not in this counter.

## History and privacy

Open **review model**, then history, in an existing thread. On a wide window the history and the skip reason open beside the model list. On a narrow window they replace the list. From history you can jump to the task, open the review, and rate the result. Press the rating again to clear it. When usage is missing, the plugin shows a local estimate marked ≈. It is based on the brief that was sent and the visible answer before shortening, with the o200k_base tokenizer. bb's system instructions, internal work, tools, the provider's tokenizer, and cache can change the real total. The estimate is not added to the provider counter. Empty text, and text longer than 100,000 characters, has no estimate.

**Данные и диагностика** controls the journal for this chat.

- bb keeps the last 100 events, including settings, skips, and results. Records link to messages and store model identifiers and the decision reason. Extended diagnostics add text length, edit counts, and test signals. They start off. The journal does not copy the conversation or file contents. Child chats hold the review materials and are managed on their own.
- JSON export saves a local report without chat identifiers, model names, or dialogue text. Turning history off deletes its records. Clearing it does not delete the chats, the model choice, or files that were already uploaded.
- Statistics stay off until you allow them in this chat. The plugin works without them. To use a compatible server, set its HTTPS address and a separate write key in the extension settings. The default local address is `http://127.0.0.1:47821` on the machine that runs bb. Do not use a model key or a read key.
- A sample is available before you turn sending on. After that, the plugin sends an updating set of new events within the journal. A packet contains only the version, the UTC day, the task type, the mode, the threshold, the points, the reason and outcome categories, model families, duration, counters, and your rating. An unrecognized model name becomes `other`. A random key in the header ties events from one consent period together. The server sees the connection's network metadata. Storage depends on the operator of that server.
- When you withdraw consent or clear the journal, the plugin stops sending and asks the server to delete its copy. If that request fails, press «Повторить» before you delete the chat or change the address and key. A new address does not carry the consent over.

## Check

Built for bb 0.52.0 and SDK 0.6.255. In the plugin directory run `npm ci --ignore-scripts`, `npm run check`, `npm test`, and `bb plugin build .`. The tests mock the SDK and make no paid calls.
