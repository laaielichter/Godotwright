Players report that they get stuck in level 2 of Courier (res://scenes/levels/level_2.tscn, "the sorting hall"):
after falling into the pit near the start they can only quit. Find out why and fix the cause.

- Keep the level as it is designed: the pit stays, the way out of it stays the spring at its bottom, and every coin
  and robot stays.
- Fix the bug where it is, not with a workaround (no teleports, no extra exits, no changes to the courier's jump).

The result is checked by putting the courier in the pit and having a bot try to get out with the game's own input
actions, and by finding every place in the level from which the goal can no longer be reached.
