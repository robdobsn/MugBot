; pause.g
; called when a print from SD card is paused (M25 / Pause button)
; Lift the nozzle 30mm so it can be cleared of dried glaze. Never rotate (X): the mug handle could hit
; the tool. No retract (glaze extruder). The page can then choose where to restart (G60 S1 + M26).
G91            ; relative positioning
G1 Z30 F1200   ; lift Z by 30mm
G90            ; absolute positioning
