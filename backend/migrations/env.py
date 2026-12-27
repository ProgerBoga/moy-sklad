from logging.config import fileConfig

from alembic import context

from app.db import VERSION_SCHEMA, get_engine

if context.config.config_file_name:
    fileConfig(context.config.config_file_name, disable_existing_loggers=False)


def run_migrations() -> None:
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    context.configure(
        dialect_name="postgresql",
        literal_binds=True,
        version_table_schema=VERSION_SCHEMA,
    )
    run_migrations()
else:
    with get_engine().connect() as connection:
        context.configure(connection=connection, version_table_schema=VERSION_SCHEMA)
        run_migrations()
