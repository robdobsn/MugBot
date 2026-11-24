; pause.g
; called when a print from SD card is paused (M25 / Pause button)
; Lift 10mm, then move 10mm past the base of the mug so the nozzle hangs clear for unblocking.
; Never rotate (X): the mug handle could hit the tool. No retract (glaze extruder).
; The mug's soft limits stop Y below the base margin, so they are off just for that move.
G91             ; relative positioning
G1 Z10 F1200    ; lift 10mm
G90             ; absolute positioning
M564 S0         ; allow moves outside the mug limits
G1 Y-10 F1500   ; 10mm beyond the base (Y0 = base)
M564 S1 H0      ; limits back on
