from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictStr, StringConstraints, field_validator

Hex = Annotated[StrictStr, StringConstraints(pattern=r"^#[0-9a-f]{6}$")]
Place = Literal["cards", "bars", "focus"]
MAX_THEMES = 50


class ThemeColors(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bg: Hex
    surface: Hex
    text: Hex
    fill: Hex
    accent: Hex
    correct: Hex
    almost: Hex
    wrong: Hex
    line: Hex | None = None


class ThemeEffects(BaseModel):
    model_config = ConfigDict(extra="forbid")
    border: Literal["none", "rgb", "glow", "shine"] = "none"
    background: Literal["none", "stars", "drift"] = "none"
    speed: Literal["calm", "lively"] = "calm"
    on: list[Place] = Field(default_factory=lambda: ["cards", "bars", "focus"], max_length=3)


class ThemeIn(BaseModel):
    name: Annotated[StrictStr, Field(max_length=40)]
    base: Literal["light", "dark"]
    colors: ThemeColors
    effects: ThemeEffects

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Give the theme a name.")
        return v


class ThemeOut(BaseModel):
    id: str
    name: str
    base: Literal["light", "dark"]
    colors: ThemeColors
    effects: ThemeEffects
