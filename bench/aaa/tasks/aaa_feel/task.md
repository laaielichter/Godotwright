Players say the courier in Courier feels floaty and late. Retune the controller in res://scripts/player/player.gd
to the feel spec in res://reference/feel-spec.md. Tiles are 16 px and physics runs at 60 frames per second.

The spec, in short:

- A full jump (jump held) peaks 3 tiles above the floor (within 5%), 0.33 s after takeoff (within 10%).
- Falling is heavier than rising: fall gravity is 1.6 to 2.2 times the rise gravity.
- Coyote time: a jump pressed 5 to 7 physics frames after running off a ledge still works.
- Jump buffer: a jump pressed up to 5 to 7 physics frames before landing happens on landing.
- Input latency: pressing left or right moves the courier within 1 physics frame.

Keep everything else the player does (hurt, bounce, respawn, the Events it sends) working.
