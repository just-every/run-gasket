# Move in from Limble

In Limble, open **Manage Assets** for the location you want to move. Choose **Bulk Actions → Update Assets** and download the current **List of Assets**. [Limble’s export instructions](https://help.limblecmms.com/en/articles/8537268-how-to-perform-a-bulk-update)

In Gasket, sign in as an owner or maintenance lead and open **More → Move in from Limble**. Upload the XLSX, or a CSV saved from the same list, with its original header row. Enter the Limble location as the default for rows with no Location value. Select **Preview Limble assets**, review the proposed hierarchy and the rejected rows, and select **Apply Limble assets**. The preview uses the worksheet row numbers so you can correct rejected entries in your copy of the export.

The numeric Limble asset ID becomes a `LIM-<id>` tag. Gasket imports the name, location, category, serial number and model. Gasket places root assets at machine level and links children as components under their Limble parent. A parent must be in the same file or an active asset from an earlier Limble import. Cycles and unresolved parents are reported before apply. If a parent lives in another Limble location, import that location first.

Description, Make, Up/Down, Purchase Date, Installation Date and Warranty Expiration go into asset notes. Gasket maps extra columns to uniquely matching custom fields and names fields that only stay in the original export, including Manually Associated Parts unless mapped as a custom field. The journal lets you download the untouched source. Work orders, PM templates, stock, attachment files and meter history require separate migration.

Re-importing an unchanged Limble row leaves the Gasket asset as it is. The preview rejects changed rows for existing Limble IDs so you can review the differences on those assets directly. Use the Limble journal to continue a large import, roll back a partial import or undo a completed import. If later Gasket records depend on an imported asset or the asset has been edited, the journal reports the blocker.
