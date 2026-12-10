"""user themes: the colour themes a user made or imported

Revision ID: 0019
Revises: 0018
"""
import sqlalchemy as sa
from alembic import op

from app.db.models.types import UTCDateTime

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_themes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("uuid", sa.String(36), nullable=False),
        sa.Column("name", sa.String(40), nullable=False),
        sa.Column("base", sa.String(5), nullable=False),
        sa.Column("data", sa.Text(), nullable=False),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.Column("sync_updated_at", sa.String(64), nullable=True),
        sa.UniqueConstraint("user_id", "uuid", name="uq_user_theme_uuid"),
    )
    op.create_index("ix_user_themes_user_id", "user_themes", ["user_id"])


def downgrade() -> None:
    op.drop_table("user_themes")
