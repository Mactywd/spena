"""la nota sulla voce di lista, come quella della dispensa

Revision ID: 0027
"""
import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"


def upgrade() -> None:
    # annullabile e senza default: le voci di prima non hanno nota, ed è la verità
    op.add_column("shopping_list_items", sa.Column("note", sa.String(300), nullable=True))


def downgrade() -> None:
    op.drop_column("shopping_list_items", "note")
