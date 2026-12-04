Level 2 of Courier (res://scenes/levels/level_2.tscn, "the sorting hall") stutters: its frames take far too long
on the CPU. Make it run fast without changing what is in it.

- Find out where the frame time goes and fix the causes in the game's scripts and scenes.
- Keep every robot (150 in the "enemies" group) and every coin (2000 in the "coins" group) as nodes in the level,
  and keep how they behave: robots patrol, turn at walls and edges, keep apart and chase the courier when they see
  it; coins bob and are picked up by walking through them.

The result is measured as the 95th percentile CPU frame time of level 2, against a reference solution on the same
machine.
