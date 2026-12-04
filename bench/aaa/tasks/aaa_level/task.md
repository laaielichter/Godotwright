Level 3 of Courier (res://scenes/levels/level_3.tscn, "the rooftops") is only a stub. Build it to the design
document in res://reference/design.md.

- The level is laid out with its `layout` text (see res://scripts/level/level.gd for what each character places).
- Every checkpoint, the secret letter and the goal must be reachable with the courier's real jump and run speed, as
  they are in res://scripts/player/player.gd. Do not change the courier.
- The moving platform must carry the courier across the big gap.

The result is checked by measuring the courier's jump, finding what can be reached from the spawn, and having a bot
play the level from the spawn to the goal with the game's own input actions.
