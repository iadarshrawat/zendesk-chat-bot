-- Reclassify historical scores and enforce the active outcomes atomically.
SET XACT_ABORT ON;

BEGIN TRY
  BEGIN TRANSACTION;
  DECLARE @reclassified INT = 0;

  IF EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE parent_object_id = OBJECT_ID(N'[{{schema}}].[{{prefix}}bot_monitor_evaluations]')
      AND name = N'{{prefix}}CK_bot_monitor_evaluations_score'
      AND definition LIKE N'%''neutral''%'
  )
  BEGIN
    ALTER TABLE [{{schema}}].[{{prefix}}bot_monitor_evaluations]
      DROP CONSTRAINT [{{prefix}}CK_bot_monitor_evaluations_score];

    UPDATE [{{schema}}].[{{prefix}}bot_monitor_evaluations]
      SET [csat_score] = 'satisfied'
      WHERE [csat_score] = 'neutral';
    SET @reclassified = @@ROWCOUNT;

    ALTER TABLE [{{schema}}].[{{prefix}}bot_monitor_evaluations] WITH CHECK
      ADD CONSTRAINT [{{prefix}}CK_bot_monitor_evaluations_score]
      CHECK ([csat_score] IN ('satisfied', 'unsatisfied', 'escalated', 'insufficient_data'));
  END;

  COMMIT TRANSACTION;
  SELECT @reclassified AS reclassified;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
