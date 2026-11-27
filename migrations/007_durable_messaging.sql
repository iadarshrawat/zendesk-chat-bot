SET XACT_ABORT ON;

BEGIN TRY
  BEGIN TRANSACTION;

  IF OBJECT_ID(N'[{{schema}}].[{{prefix}}bot_webhook_inbox]', N'U') IS NULL
  BEGIN
    CREATE TABLE [{{schema}}].[{{prefix}}bot_webhook_inbox] (
      [sequence_id] BIGINT IDENTITY(1, 1) NOT NULL,
      [event_id] CHAR(64) NOT NULL,
      [conversation_id] NVARCHAR(128) NOT NULL,
      [event_type] VARCHAR(32) NOT NULL,
      [payload_json] NVARCHAR(MAX) NULL,
      [status] VARCHAR(24) NOT NULL,
      [attempts] INT NOT NULL,
      [available_at] DATETIME2(3) NOT NULL,
      [lease_until] DATETIME2(3) NULL,
      [locked_by] NVARCHAR(128) NULL,
      [delivery_started] BIT NOT NULL,
      [created_at] DATETIME2(3) NOT NULL,
      [completed_at] DATETIME2(3) NULL,
      CONSTRAINT [{{prefix}}PK_bot_webhook_inbox] PRIMARY KEY CLUSTERED ([event_id]),
      CONSTRAINT [{{prefix}}CK_bot_webhook_inbox_status] CHECK (
        ([status] IN ('pending', 'processing') AND [payload_json] IS NOT NULL AND ISJSON([payload_json]) = 1 AND [completed_at] IS NULL)
        OR ([status] IN ('done', 'failed', 'delivery_uncertain') AND [payload_json] IS NULL AND [completed_at] IS NOT NULL)
      ),
      CONSTRAINT [{{prefix}}CK_bot_webhook_inbox_lease] CHECK (
        ([status] = 'processing' AND [lease_until] IS NOT NULL AND [locked_by] IS NOT NULL)
        OR ([status] <> 'processing' AND [lease_until] IS NULL AND [locked_by] IS NULL)
      )
    );
    CREATE INDEX [{{prefix}}idx_bot_inbox_ready]
      ON [{{schema}}].[{{prefix}}bot_webhook_inbox] ([status], [sequence_id]);
    CREATE INDEX [{{prefix}}idx_bot_inbox_conversation]
      ON [{{schema}}].[{{prefix}}bot_webhook_inbox] ([conversation_id], [sequence_id]);
    CREATE INDEX [{{prefix}}idx_bot_inbox_completed]
      ON [{{schema}}].[{{prefix}}bot_webhook_inbox] ([completed_at]);
  END;

  IF OBJECT_ID(N'[{{schema}}].[{{prefix}}bot_message_link_deliveries]', N'U') IS NULL
  BEGIN
    CREATE TABLE [{{schema}}].[{{prefix}}bot_message_link_deliveries] (
      [message_id] NVARCHAR(128) NOT NULL,
      [links_json] NVARCHAR(MAX) NOT NULL,
      [created_at] DATETIME2(3) NOT NULL,
      CONSTRAINT [{{prefix}}PK_bot_message_link_deliveries] PRIMARY KEY CLUSTERED ([message_id]),
      CONSTRAINT [{{prefix}}CK_bot_message_link_deliveries_links_json] CHECK (ISJSON([links_json]) = 1)
    );
  END;

  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
