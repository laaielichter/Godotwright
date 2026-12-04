Courier has sound effects in res://audio/sfx/ and a voice line for the post office clerk in res://audio/voice/, but
the game plays none of them, and the music is mastered far too hot. Do a sound pass:

- Every one of these gameplay actions plays its sound effect when it happens (within 50 ms): jump, land, coin,
  checkpoint, stomp, hurt, pause, select, door. The game announces each one on the Events autoload
  (`Events.action`, see res://scripts/autoload/events.gd); the clerk's line is the "dialogue" action.
- Put music, sound effects and the voice on their own audio buses (Music, SFX, Dialogue).
- The whole mix sits between -16 and -12 LUFS integrated, its true peak stays at or under -1 dBTP, and nothing clips.
- While the clerk speaks, the music dips by at least 4 dB, and comes back after.
