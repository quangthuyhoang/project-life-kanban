"""Field types and validator helpers shared by the request schemas."""

from typing import Annotated

from pydantic import AfterValidator, Field
from pydantic.config import JsonDict


def storable_text(value: str) -> str:
    """Postgres text cannot hold NUL or unpaired surrogates."""
    if "\x00" in value or any("\ud800" <= char <= "\udfff" for char in value):
        raise ValueError("contains characters that cannot be stored")
    return value


def reject_null(value: object) -> object:
    """A "before" validator for PATCH fields that may be left out but not cleared."""
    if value is None:
        raise ValueError("may be left out but not set to null")
    return value


def omit_default(schema: JsonDict) -> None:
    """Keep defaults out of OpenAPI: the generated TS types would make those fields required."""
    schema.pop("default", None)


Text = Annotated[str, AfterValidator(storable_text)]
Position = Annotated[float, Field(allow_inf_nan=False)]
