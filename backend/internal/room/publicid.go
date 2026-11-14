package room

import (
	"crypto/sha256"
	"encoding/hex"
)

// PublicID is the room-scoped handle other clients see for a guest.
// Raw guest IDs act as credentials (they carry votes and songs), so they never leave the server.
func PublicID(roomCode, guestID string) string {
	sum := sha256.Sum256([]byte(roomCode + ":" + guestID))
	return hex.EncodeToString(sum[:])[:12]
}
