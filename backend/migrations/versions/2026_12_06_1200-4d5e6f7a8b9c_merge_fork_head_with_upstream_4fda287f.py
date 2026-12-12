"""merge fork head with upstream 4fda287f

Revision ID: 4d5e6f7a8b9c
Revises: 1c2d3e4f5a6b, bad2e0ed50a3

Unifies the two heads left by the 2026-12-06 upstream reconcile (8adb8d0b..4fda287f):
  - 1c2d3e4f5a6b : the fork's merge head from the 2026-10-31 reconcile
  - bad2e0ed50a3 : upstream #2155, series_sample drops its id column

Neither side depends on the other, so this is an empty merge revision, same shape
as 1c2d3e4f5a6b before it. A merge revision (rather than re-pointing either head)
is required because 1c2d3e4f5a6b is already recorded on every fork database.
"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "4d5e6f7a8b9c"
down_revision: Union[str, None] = ("1c2d3e4f5a6b", "bad2e0ed50a3")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
