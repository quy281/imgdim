-- Migration 0005: Add remnant description / source note to board_qr
ALTER TABLE board_qr ADD COLUMN description TEXT NOT NULL DEFAULT '';
