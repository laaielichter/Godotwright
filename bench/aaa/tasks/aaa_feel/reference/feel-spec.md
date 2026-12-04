# Courier: controller feel spec

Measured on a flat floor, from the frame the input is pressed, at 60 physics frames per second. Tiles are 16 px.

| Measure | Target | Accepted |
| --- | --- | --- |
| Apex of a full jump (jump held) | 3 tiles (48 px) above the floor | 2.85 to 3.15 tiles |
| Time from takeoff to apex | 0.33 s | 0.297 to 0.363 s |
| Fall gravity / rise gravity | about 1.9 | 1.6 to 2.2 |
| Coyote time (jump after leaving a ledge) | 6 frames | 5 to 7 frames |
| Jump buffer (jump pressed before landing) | 6 frames | 5 to 7 frames |
| Input latency (left/right to first movement) | 0 frames | at most 1 frame |
