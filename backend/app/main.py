from pathlib import Path

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import __version__
from app.api.routes import auth, dictionary, fs, games, lyrics, playlists, scores, settings, songs, tracklist, discovery, backup, sync, themes
from app.core.config import settings as env
from app.core.errors import (
    AppError, app_error_handler, http_error_handler, unhandled_error_handler, validation_error_handler,
)
from app.core.logging import configure_logging


def mount_frontend(app: FastAPI, dist_dir: str) -> bool:
    """Serve the built frontend (production: one process, one port). API routes win: this mount comes last."""
    if dist_dir and (Path(dist_dir) / "index.html").is_file():
        app.mount("/", StaticFiles(directory=dist_dir, html=True), name="frontend")
        return True
    return False


@asynccontextmanager
async def lifespan(_: FastAPI):
    runner = None
    if (env.google_client_id or env.google_web_client_id) and env.sync_runner:  # cloud sync is only there when a Google client is configured
        from app.api.deps import get_sync_runner

        runner = get_sync_runner()
        runner.start()
    yield
    if runner is not None:
        runner.stop()


def create_app(frontend_dist: str = "") -> FastAPI:
    configure_logging()
    app = FastAPI(title="Chorus", lifespan=lifespan)
    app.add_exception_handler(AppError, app_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(StarletteHTTPException, http_error_handler)
    app.add_exception_handler(Exception, unhandled_error_handler)
    app.include_router(auth.router)
    app.include_router(fs.router)
    app.include_router(songs.router)
    app.include_router(tracklist.router)
    app.include_router(discovery.router)
    app.include_router(lyrics.router)
    app.include_router(games.router)
    app.include_router(scores.router)
    app.include_router(dictionary.router)
    app.include_router(playlists.router)
    app.include_router(settings.router)
    app.include_router(backup.router)
    app.include_router(sync.router)
    app.include_router(themes.router)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "app": "chorus", "version": __version__}

    mount_frontend(app, frontend_dist)
    return app


app = create_app(env.frontend_dist)
