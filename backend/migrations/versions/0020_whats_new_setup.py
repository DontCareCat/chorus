"""What's new and setup guide: what each account has seen

Revision ID: 0020
Revises: 0019
"""
import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch:
        batch.add_column(sa.Column("whats_new_seen", sa.String(64), nullable=True))
        batch.add_column(sa.Column("whats_new_since", sa.String(64), nullable=True))
        batch.add_column(sa.Column("setup_done", sa.String(64), nullable=True))
    # Accounts on an install that was used already never get the guide, and have seen 0.4.0, so What's new is news to them.
    # A fresh install also runs this, with its guest already made (0003): nothing to mark there.
    used = op.get_bind().execute(sa.text(
        "SELECT (SELECT COUNT(*) FROM songs) + (SELECT COUNT(*) FROM games) + (SELECT COUNT(*) FROM users WHERE is_guest = 0)"
    )).scalar_one()
    if used:
        op.execute("UPDATE users SET setup_done = '0.4.0', whats_new_seen = '0.4.0'")


def downgrade() -> None:
    with op.batch_alter_table("users") as batch:
        batch.drop_column("setup_done")
        batch.drop_column("whats_new_since")
        batch.drop_column("whats_new_seen")
