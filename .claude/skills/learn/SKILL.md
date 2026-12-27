---
name: learn
description: Turn a mistake into something that stops it happening again. Use after a bug reached players, a release was undone, the owner had to correct something, or an expert missed a problem.
---

1. Say what went wrong in one sentence, and which check should have caught it.
2. Use the strongest fix that fits, in this order:
   - a test that fails because of the mistake
   - a change that makes the mistake impossible
   - a line in `REVIEW.md`, or in the agent that missed it, if someone could have seen it in the change
   - a line in `CLAUDE.md`, if it is a fact nobody could have known from the code
   - a note in project memory, if it is about how the owner wants things done
3. Look for the same mistake elsewhere and fix it there too.
4. When you add a line, look for one that is out of date and remove it. These files work because they are short.
5. If a review missed it, save the change that got through as a new case beside the others in the project folder,
   `/mnt/project-files/reviews/reviewer-test/`, and follow the README there to test the reviewer again.
6. Don't write a rule for a mistake that happened once and that a test now covers. Never weaken a test or a safety rule here.

Changes to these files go through a pull request like any other change.
