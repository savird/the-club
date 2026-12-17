"""Entry point (Vercel's FastAPI service, uvicorn main:app). The app itself is in app/main.py."""
from app.core import config
from app.main import app

__all__ = ["app"]

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=config.PORT)
