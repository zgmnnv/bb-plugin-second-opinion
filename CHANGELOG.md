# Changelog

[По-русски](CHANGELOG.ru.md)

**0.5.3** is the current release, tag `v0.5.3`.

The plugin version in bb is the `version` field in `package.json`. The catalog description is one English sentence. The same version is described in English here and in Russian in [CHANGELOG.ru.md](CHANGELOG.ru.md).

## [0.5.3] — 2026-12-25

### Added

- The interface is English or Russian. English is the default. In the review menu, Русский and English sit under Off, Smart, and Custom. On a phone they are on the Modes page. When Custom replaces the model list, the switch stays on that page. The choice stays in this browser.
- A comparison draft follows the interface language. Both the English and Russian openings are recognized, so the draft does not start another review.

Review thread titles stay in Russian. The reviewer still answers in the language of the task.

## [0.5.2] — 2026-12-24

### Changed

- On a phone the review menu is a bottom sheet in the visual viewport, full width, rounded on top, with a peek of the thread above it. The button matches bb's model button: a provider icon, «Ревью · {model}» (or «Ревью» when off), and a chevron. Autoreview is the checkbox in the sheet's top row.
- The sheet body is the model list. Depth is one horizontal row of pills. History, the last decision, and Выкл/Smart/Custom sit behind «Режимы». A downward pull closes the sheet. On a phone these pages stay inside the sheet, including when the window is wider than 708px.
- While the sheet is open, focus stays on the review button inside the composer, so the keyboard hides and the one-line field stays mounted. Closing the sheet returns the caret. Number criteria on a phone are steppers.
- «Отправить с ревью» and «Без ревью» are gone. A normal send follows Autoreview. A one-off review is `/review` or `/ревью` at the start or the end of a message.

## [0.5.1] — 2026-12-23

### Changed

- The reviewer can be another model of the same provider, including the same model. The picker lists that provider, and a saved choice stays when the main provider matches it.
- Autoreview sits to the right of the review model. A click changes it, and a check mark shows while it is on. A new choice does not review on its own until it is on. `/review` and «Отправить с ревью» still start a review. The Custom option to call the main model after a review is gone: only Autoreview returns the result to the thread.
- The main-model turn after Autoreview does not start another review. The bb notice is not a human request. A service turn does not drop a request that was already accepted. When one turn contains both, the review uses the human request.

## [0.5.0] — 2026-12-23

The difference from 0.4.1. Tag `v0.5.0`.

### Added

- A review thread is titled by the kind of work and a short phrase from the task: «PR», «Исследование», «Выбор», «Код», «Архитектура», or «Проверка». The model name stays on the review card.
- `/review` and `/ревью` at the start or at the end of a message force one review. The command is left out of the brief, the title, and the classifier. The same command in the middle of a sentence does not count.
- History and the skip reason open beside the model list on a wide window. On a narrow window they take the list's place. The back control is «Модели».
- Rows, buttons, and disclosure arrows use the same height and chevrons as bb.

### Changed

- The reviewer is asked for every finding. Each finding needs a basis, a consequence, and a way to check. The previous cap of two remarks and 600 characters is gone. The material budget is unchanged: about 1,400 characters of the task and 3,400 of the answer, up to 4,800 for a decision.
- One completed file change recorded in the bb thread starts a review, including Markdown, styles, images, SVG, text, and lockfiles. A skill or a rule in `.md` counts. Cosmetic wording with no recorded file still does not start a review.
- `+ревью`, `-ревью`, and phrases such as «без ревью» no longer change the decision. «Отправить с ревью» and «Без ревью» in the review-model menu still apply to that one message.

An edit made outside the bb thread is still invisible. The plugin does not watch the project folder.

## [0.4.1] — 2026-12-23

Published on GitHub `main`.

- The review picker sits more predictably, a draft can preselect a review, and the menu offers the reasoning levels bb reports for the model.
- The composer button shows the reviewer icon and display name.
- The Custom panel aligns with the model list. One Save action remains. The side panel closes with a close icon.
- The file and API notice has more room under Save.

## [0.4.0] — 2026-12-22

- Local history of reviews, a rating on the result, a token estimate, and consent-based statistics. Statistics stay off until the chat allows them.

## [0.3.1] — 2026-12-22

- Unset fields are omitted at the bb JSON boundary.

## [0.3.0] — 2026-12-22

- First release. A second model reviews code and technical decisions in bb, with Smart selection and Custom weights.
