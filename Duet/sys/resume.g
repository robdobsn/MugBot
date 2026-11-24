; resume.g
; called before a paused SD print carries on (M24 / Resume button)
; Restore point 1 is where the print paused, or the redraw point the page chose (G60 S1).
G1 R1 X0 Y0 Z5 F3000 ; over the restore point, 5mm up
G1 R1 X0 Y0 Z0 F600  ; down to the drawing height there
M83                  ; relative extruder moves
G1 E0.1 F300         ; small push to restart the glaze flow (uL)
