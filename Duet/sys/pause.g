; pause.g
; called when a print from SD card is paused
; Only lift the tool clear - never rotate (X) as the mug handle could hit the tool,
; and don't retract (glaze extruder)
G91            ; relative positioning
G1 Z5 F360     ; lift Z by 5mm
G90            ; absolute positioning
