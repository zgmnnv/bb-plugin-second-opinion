A second model checks the answer before you rely on it. Smart decides on your machine whether that check is worth a model call, so ordinary chat does not spend a review.

## What you get

- A review after the main answer is finished. The reviewer can be another model of the same provider.
- Local Smart scoring for code, pull requests, research, and technical choices. One file change recorded in the thread is enough, including Markdown skills and rules.
- Custom weights and a threshold.
- `/review` or `/ревью` at the start or the end of a message, and the same one-off choice from the review-model menu.
- A task title on the review, local history, a token estimate, and statistics that stay off until you allow them.

## How a review starts

Review is off until you pick a model. Smart starts at 3 points. Pull-request review, research, risky changes, and a failed check weigh more than a short task. Cosmetic wording with no recorded file does not start a review. Edits made outside the bb thread are not visible.

The reviewer receives a clipped task and answer, or a diff, excerpts, or the original constraints when that is the job. It is asked for every finding, each with a basis, a consequence, and a way to check. The child thread can write because it uses accept-edits in the same folder. With Autoreview, bb returns the result to the original thread once. The reply to that notice does not start another review, and a service turn does not drop a request that was already accepted.

Requires bb 0.52 or newer. The reviewer can be another model of the same provider. A review can incur provider charges. The local decision does not.

Version 0.5.3. The interface is English or Russian, English by default. English and Russian guides: README.md and README.ru.md.
