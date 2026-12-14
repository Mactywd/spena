"""`recipe_changes.replaced`: quel che la ricetta a mano ha tolto a quella di Claude

La sostituzione (il `POST` di «Scrivi la ricetta» sulla ricetta intatta di Claude) toglie
gli ingredienti che Claude aveva creato e che nient'altro usa, e scrive reparto, costo,
tempi e foto del modulo. L'istantanea (`before`) dice solo gli id delle righe: qui stanno
le fotografie degli ingredienti tolti e i cinque campi di prima, per «Annulla» (piano
2026-12-14 «Ricette senza lavoro perso», decisioni 8 e 9). Le modifiche di prima, e tutte
quelle che non sostituiscono, hanno `NULL`.

Revision ID: 0029
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0029"
down_revision = "0028"


def upgrade() -> None:
    op.add_column("recipe_changes", sa.Column("replaced", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("recipe_changes", "replaced")
