"""Keep query strings out of the server's request logs: they carry webhook keys, order link keys and what people searched for.

uvicorn logs the full address of every request ("uvicorn.access") and live connection ("uvicorn.error").
Anything this app logs itself has to leave them out on its own.
"""
import logging


class NoQueryStrings(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(a.split("?", 1)[0] + "?..." if isinstance(a, str) and a.startswith("/") and "?" in a else a for a in record.args)
        return True


def start() -> None:
    for name in ("uvicorn.access", "uvicorn.error"):
        logger = logging.getLogger(name)
        if not any(isinstance(f, NoQueryStrings) for f in logger.filters):
            logger.addFilter(NoQueryStrings())
