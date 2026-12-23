# Changelog

[По-русски](CHANGELOG.ru.md)

**0.5.1** is the current `main`. It is not a release tag, so the bb catalog still ignores it until a tag such as `v0.5.1` is published.

The plugin version in bb is the `version` field in `package.json`. The catalog description is one English sentence. The same version is described in English here and in Russian in [CHANGELOG.ru.md](CHANGELOG.ru.md).

## [0.5.1] — 2026-12-23

### Changed

- The reviewer can be another model of the same provider, including the same model. The picker lists that provider, and a saved choice stays when the main provider matches it.
- An Autoreview checkbox sits to the right of the review model. A new choice does not review on its own until it is checked. `/review` and «Отправить с ревью» still start a review. The Custom option to call the main model after a review is gone: only Autoreview returns the result to the thread.
- The main-model turn after Autoreview does not start another review. The bb notice is not a human request. A service turn does not drop a request that was already accepted. When one turn contains both, the review uses the human request.

## [0.5.0] — 2026-12-23

The difference from 0.4.1. Not a release tag yet.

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
