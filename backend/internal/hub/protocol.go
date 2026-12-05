// Package hub implements the real-time room protocol over WebSockets.
//
// Each active room is owned by one actor goroutine (RoomHub) that applies every message
// serially, broadcasts the result, and persists snapshots in the background.
package hub

import (
	"encoding/json"
	"slices"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

// Client -> server message types.
const (
	TypeJoinRoom       = "join_room"
	TypeAddSong        = "add_song"
	TypeToggleVote     = "toggle_vote"
	TypeSongError      = "song_error"
	TypeHostPopNext    = "host_pop_next"
	TypeHostSkip       = "host_skip"
	TypeHostRemoveSong = "host_remove_song"
	TypeHostPause      = "host_pause"
	TypeHostResume     = "host_resume"
	TypeHostBanGuest   = "host_ban_guest"
	TypeHostLockQueue  = "host_lock_queue"
	TypeHostCloseRoom  = "host_close_room"
	TypeHostMoveSong   = "host_move_song"
	TypeHostUnpinSong  = "host_unpin_song"
	TypeHostSongLimit  = "host_set_song_limit"
	TypeHostPlayback   = "host_playback"
	TypeHostRestart    = "host_restart_song"
	TypeHostClearQueue = "host_clear_queue"
	TypeHostSetMod     = "host_set_moderator"
	TypeHostVideos     = "host_set_accept_videos"
	TypeHostImport     = "host_import_playlist"
	TypeHostLike       = "host_like_song" // like/unlike on the host's connected YouTube Music account
	TypeHostPlayNow    = "host_play_now"  // start a queued song right away
	TypeHostPlaySong   = "host_play_song" // start a song from the Played list right away
	TypeHostRate       = "host_rate_song" // like / dislike / clear on the connected account (host_like_song: old form)
	TypeHostStyle      = "host_set_autoplay_style"
	TypeHostAudio      = "host_set_host_audio" // Host Audio Mode: music only on the host's device
	TypeRemoveOwn      = "remove_own_song"     // a guest removes their own song nobody else voted for
	TypeToggleVoteOff  = "toggle_remove_vote"  // vote (or take back the vote) to remove a song
)

// Song ratings in host_rate_song and like_status.
const (
	RatingLike    = "like"
	RatingDislike = "dislike"
	RatingNone    = "none"
)

// Who may send each privileged message. Moderators get everything except these host-only ones.
var hostOnlyTypes = map[string]bool{
	TypeHostCloseRoom: true, TypeHostSetMod: true, TypeHostClearQueue: true, TypeHostVideos: true, TypeHostImport: true,
	TypeHostPlayNow: true, TypeHostPlaySong: true, TypeHostStyle: true, TypeHostAudio: true,
}

// Sent by the host's player itself (it is the party's master timeline): only the /host
// connection, never a co-host.
var playerTypes = map[string]bool{TypeHostPopNext: true, TypeSongError: true, TypeHostPlayback: true, TypeHostLike: true, TypeHostRate: true}

var moderatorTypes = map[string]bool{
	TypeHostSkip: true, TypeHostPause: true, TypeHostResume: true, TypeHostRestart: true, TypeHostRemoveSong: true,
	TypeHostBanGuest: true, TypeHostMoveSong: true, TypeHostUnpinSong: true, TypeHostLockQueue: true, TypeHostSongLimit: true,
}

// Server -> client message types.
const (
	TypeJoined       = "joined"
	TypeQueueUpdated = "queue_updated"
	TypeNowPlaying   = "now_playing"
	TypeHostStatus   = "host_status"
	TypeRoomClosed   = "room_closed"
	TypeError        = "error"
	TypeRoster       = "roster_updated"
	TypeRoleUpdated  = "role_updated"
	TypeImportDone   = "import_done"
	TypeLikeStatus   = "like_status"     // to the /host tab: like state of the current song on its account
	TypeHistory      = "history_updated" // the "Played" list (on join and when a song ends)
	TypePersonJoined = "person_joined"   // to the host's /host tab only: someone new entered the party
)

// Roles.
const (
	RoleHost   = "host"
	RoleCohost = "cohost" // joined with the secret co-host nickname: host powers, not the player
	// CohostDisplayName replaces the co-host's nickname everywhere others can see it.
	CohostDisplayName = "Host"
	RoleModerator     = "moderator"
	RoleGuest         = "guest"
)

// Error codes (in addition to the room.Code* rule codes).
const (
	CodeInvalidMessage   = "invalid_message"
	CodeNotJoined        = "not_joined"
	CodeAlreadyJoined    = "already_joined"
	CodeInvalidHostToken = "invalid_host_token"
	CodeHostReplaced     = "host_replaced"
	CodeBanned           = "banned"
	CodeRoomFull         = "room_full"
	CodeRoomNotFound     = "room_not_found"
	CodeNotHost          = "not_host"
	CodeNotAllowed       = "not_allowed" // moderators can't do host-only actions
	CodeInvalidPlaylist  = "invalid_playlist"
	CodeImportFailed     = "import_failed"
	CodeLikeFailed       = "like_failed"
	CodeSongUnplayable   = "song_unplayable"
	CodeSongVotedOff     = "song_voted_off" // to the adder: the party voted their song off
	CodeRateLimited      = "rate_limited"
	CodeInternal         = "internal_error"
)

// WebSocket close codes. 4xxx codes are terminal: clients must NOT auto-reconnect.
// 1001 (going away) means the server is restarting: clients should reconnect.
const (
	CloseBanned           = 4001
	CloseHostReplaced     = 4002
	CloseInvalidHostToken = 4003
	CloseRoomClosed       = 4004
	CloseRoomFull         = 4005
	CloseRoomNotFound     = 4006
	CloseProtocolError    = 4007
)

// Room close reasons (room_closed payload).
const (
	ReasonClosedByHost = "closed_by_host"
	ReasonExpired      = "expired"
)

// Envelope is the wire format of every message in both directions.
type Envelope struct {
	Type      string          `json:"type"`
	Payload   json.RawMessage `json:"payload,omitempty"`
	RequestID string          `json:"requestId,omitempty"`
}

type outEnvelope struct {
	Type    string `json:"type"`
	Payload any    `json:"payload"`
}

// --- Client -> server payloads ---

type JoinPayload struct {
	GuestID   string `json:"guestId"`
	Nickname  string `json:"nickname,omitempty"`
	HostToken string `json:"hostToken,omitempty"`
}

type AddSongPayload struct {
	Song room.Song `json:"song"`
}

type ItemPayload struct {
	ItemID string `json:"itemId"`
}

type SongErrorPayload struct {
	ItemID    string `json:"itemId"`
	ErrorCode int    `json:"errorCode"`
}

type CurrentItemPayload struct {
	CurrentItemID string `json:"currentItemId"`
}

type BanPayload struct {
	PublicID string `json:"publicId"`
}

type LockPayload struct {
	Locked bool `json:"locked"`
}

type MovePayload struct {
	ItemID  string `json:"itemId"`
	ToIndex int    `json:"toIndex"`
}

// PlaybackPayload is the host player's timeline report (state changes + a heartbeat while playing).
type PlaybackPayload struct {
	ItemID     string `json:"itemId"`
	State      string `json:"state"` // "playing" | "paused"
	PositionMs int64  `json:"positionMs"`
}

type SetModPayload struct {
	PublicID  string `json:"publicId"`
	Moderator bool   `json:"moderator"`
}

type VideosPayload struct {
	Accept bool `json:"accept"`
}

type ImportPayload struct {
	URL string `json:"url"`
}

type RosterUser struct {
	PublicID string `json:"publicId"`
	Nickname string `json:"nickname,omitempty"`
	Role     string `json:"role"`
}

type RosterPayload struct {
	Users []RosterUser `json:"users"`
}

type RolePayload struct {
	Role string `json:"role"`
}

type LikePayload struct {
	VideoID string `json:"videoId"`
	Like    bool   `json:"like"`
}

type RatePayload struct {
	VideoID string `json:"videoId"`
	Rating  string `json:"rating"` // like | dislike | none
}

type StylePayload struct {
	Style string `json:"style"`
}

type HostAudioPayload struct {
	On bool `json:"on"`
}

// PersonJoinedPayload: someone entered the party (sent to the host tab only, never to guests).
type PersonJoinedPayload struct {
	Nickname string `json:"nickname,omitempty"`
	Role     string `json:"role"`
}

// LikeStatusPayload: Available is false when no YouTube Music account is connected (hide the button).
type LikeStatusPayload struct {
	VideoID   string `json:"videoId"`
	Liked     bool   `json:"liked"`
	Disliked  bool   `json:"disliked"`
	Available bool   `json:"available"`
	// Expired: an account is connected but YouTube rejected its login (reconnect it).
	Expired bool `json:"expired,omitempty"`
}

type ImportDonePayload struct {
	Title   string `json:"title"`
	Added   int    `json:"added"`
	Skipped int    `json:"skipped"`
}

type PlaySongPayload struct {
	VideoID string `json:"videoId"`
}

type SongLimitPayload struct {
	Limit int `json:"limit"` // 0 = unlimited
}

// --- Server -> client payloads ---

type JoinedPayload struct {
	Role     string `json:"role"` // "host" | "moderator" | "guest"
	PublicID string `json:"publicId"`
	Code     string `json:"code"`
}

type GuestDTO struct {
	PublicID string `json:"publicId"`
	Nickname string `json:"nickname,omitempty"`
}

type QueueItemDTO struct {
	ID         string    `json:"id"`
	Song       room.Song `json:"song"`
	AddedBy    *GuestDTO `json:"addedBy"`
	Votes      int       `json:"votes"`
	VotedByMe  bool      `json:"votedByMe"`
	AddedByMe  bool      `json:"addedByMe"`
	IsAutoplay bool      `json:"isAutoplay"`
	AddedAt    time.Time `json:"addedAt"`
	ByHost     bool      `json:"byHost"`   // "Host pick"
	Pinned     bool      `json:"pinned"`   // "Pinned by host"
	Imported   bool      `json:"imported"` // from a playlist import ("Playlist")
	// Vote-off (Phase 20): remove votes so far, how many it needs with the people present now,
	// whether this viewer voted, may remove it as its adder, or may vote it off.
	RemoveVotes     int  `json:"removeVotes"`
	RemoveNeeded    int  `json:"removeNeeded"`
	RemoveVotedByMe bool `json:"removeVotedByMe"`
	CanRemove       bool `json:"canRemove"`
	CanVoteOff      bool `json:"canVoteOff"`
}

type QueueUpdatedPayload struct {
	Queue        []QueueItemDTO `json:"queue"`
	Locked       bool           `json:"locked"`
	SongLimit    int            `json:"songLimit"` // max waiting songs per guest; 0 = unlimited
	AcceptVideos bool           `json:"acceptVideos"`
	// AutoplayStyle: room.AutoplayStyles. HostAudioOnly: music plays only on the host's device.
	AutoplayStyle string `json:"autoplayStyle"`
	HostAudioOnly bool   `json:"hostAudioOnly"`
}

type NowPlayingPayload struct {
	Item       *QueueItemDTO `json:"item"`
	Paused     bool          `json:"paused"`
	PositionMs int64         `json:"positionMs"` // playback position at ServerTime
	ServerTime int64         `json:"serverTime"` // unix ms when this message was built
}

// PlayedDTO is one song of the "Played" list. The same for every viewer.
type PlayedDTO struct {
	ID         string    `json:"id"`
	Song       room.Song `json:"song"`
	AddedBy    *GuestDTO `json:"addedBy"`
	IsAutoplay bool      `json:"isAutoplay"`
	ByHost     bool      `json:"byHost"`
	Imported   bool      `json:"imported"`
	PlayedAt   time.Time `json:"playedAt"`
}

// HistoryPayload: songs that played, oldest first.
type HistoryPayload struct {
	Items []PlayedDTO `json:"items"`
}

type HostStatusPayload struct {
	Connected bool `json:"connected"`
}

type RoomClosedPayload struct {
	Reason string `json:"reason"`
}

type ErrorPayload struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"requestId,omitempty"`
}

// toDTO renders a queue item for one viewer. Raw guest IDs and voter lists never leave the server.
// present: the public IDs of the people connected now (for RemoveNeeded).
func toDTO(r *room.Room, code string, it *room.QueueItem, viewerGuestID string, present []string) QueueItemDTO {
	d := QueueItemDTO{
		ID:         it.ID,
		Song:       it.Song,
		Votes:      len(it.Voters),
		IsAutoplay: it.IsAutoplay,
		AddedAt:    it.AddedAt,
		ByHost:     it.ByHost,
		Pinned:     it.Pinned,
		Imported:   it.Imported,

		RemoveVotes:     len(it.RemoveVoters),
		RemoveNeeded:    r.RemoveNeeded(it, present),
		RemoveVotedByMe: slices.Contains(it.RemoveVoters, viewerGuestID),
		CanRemove:       room.CanRemoveOwn(viewerGuestID, it),
		CanVoteOff:      room.CanVoteOff(viewerGuestID, it),
	}
	for _, v := range it.Voters {
		if v == viewerGuestID {
			d.VotedByMe = true
			break
		}
	}
	if it.AddedBy != nil {
		d.AddedBy = &GuestDTO{PublicID: room.PublicID(code, it.AddedBy.GuestID), Nickname: it.AddedBy.Nickname}
		d.AddedByMe = it.AddedBy.GuestID == viewerGuestID
	}
	return d
}

func encode(msgType string, payload any) []byte {
	b, err := json.Marshal(outEnvelope{Type: msgType, Payload: payload})
	if err != nil {
		// All payloads are plain structs; this cannot happen in practice.
		panic("hub: marshal " + msgType + ": " + err.Error())
	}
	return b
}

func errorMsg(code, message, requestID string) []byte {
	return encode(TypeError, ErrorPayload{Code: code, Message: message, RequestID: requestID})
}
