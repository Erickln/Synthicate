from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Song(CamelModel):
    video_id: str
    title: str
    artist: str
    thumbnail: str
    duration_seconds: int
    kind: str  # "song" (YouTube Music audio track) | "video" (official music video)


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorBody(BaseModel):
    error: ErrorDetail


class HealthBody(BaseModel):
    status: str
    personalized: bool = False  # a YouTube Music account is connected


class PlaylistBody(CamelModel):
    title: str
    songs: list[Song]
    total: int  # tracks in the playlist before filtering
