"""via `ingredients.composition_ref`, che nessuno ha mai scritto

La decisione 6 della spec S4 («popolato in fase 3», mai scritta) la lasciava
com'era; nessun codice l'ha mai scritta, quindi la colonna è sempre vuota.

Revision ID: 0028
"""
import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0027"


def upgrade() -> None:
    op.drop_column("ingredients", "composition_ref")


def downgrade() -> None:
    # Torna com'era: vuota, nullable.
    op.add_column("ingredients", sa.Column("composition_ref", sa.String(60), nullable=True))
