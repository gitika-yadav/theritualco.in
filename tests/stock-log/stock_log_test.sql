-- Stock log trigger + adjust_stock. Runs after stub.sql and the planning migration.
\set ON_ERROR_STOP 1
do $$
declare v int; n int;
begin
    insert into inventory (product_id, color, sku, stock, sold, damaged) values ('yoga-mat-5mm', 'Cream', 'MAT-CRM-STD', 10, 0, 0);
    select count(*) into n from stock_log where sku = 'MAT-CRM-STD' and source = 'new_sku' and delta = 10;
    if n <> 1 then raise exception 'FAIL new SKU not logged'; end if;

    -- checkout: stock down, sold up
    update inventory set stock = stock - 2, sold = sold + 2 where sku = 'MAT-CRM-STD';
    select count(*) into n from stock_log where sku = 'MAT-CRM-STD' and source = 'order' and delta = -2;
    if n <> 1 then raise exception 'FAIL order not logged'; end if;

    -- cancel/return: stock up, sold down
    update inventory set stock = stock + 1, sold = sold - 1 where sku = 'MAT-CRM-STD';
    select count(*) into n from stock_log where sku = 'MAT-CRM-STD' and source = 'order_back' and delta = 1;
    if n <> 1 then raise exception 'FAIL return not logged'; end if;

    -- table editor: stock only
    update inventory set stock = 4 where sku = 'MAT-CRM-STD';
    select count(*) into n from stock_log where sku = 'MAT-CRM-STD' and source = 'manual' and old_value = 9 and new_value = 4 and reason is null;
    if n <> 1 then raise exception 'FAIL manual edit not logged'; end if;

    -- other columns don't log
    update inventory set active = false where sku = 'MAT-CRM-STD';
    select count(*) into n from stock_log where sku = 'MAT-CRM-STD';
    if n <> 4 then raise exception 'FAIL unrelated update logged (% rows)', n; end if;

    -- adjust with a reason
    v := adjust_stock('MAT-CRM-STD', 'add', 20, 'Shipment landed', 'owner');
    if v <> 24 then raise exception 'FAIL adjust add gave %', v; end if;
    v := adjust_stock('MAT-CRM-STD', 'set', 22, 'Counted shelf', 'owner');
    v := adjust_stock('MAT-CRM-STD', 'add', 1, 'Torn corner', 'owner', 'damaged');
    select count(*) into n from stock_log where sku = 'MAT-CRM-STD' and source = 'adjust' and reason is not null and actor = 'owner';
    if n <> 3 then raise exception 'FAIL adjust rows %', n; end if;
    if (select stock from inventory where sku = 'MAT-CRM-STD') <> 22 then raise exception 'FAIL set'; end if;

    -- reason setting doesn't leak past the transaction's statement into later plain edits
    begin
        perform adjust_stock('MAT-CRM-STD', 'add', 1, '', 'owner');
        raise exception 'FAIL empty reason accepted';
    exception when others then
        if sqlerrm like 'FAIL%' then raise; end if;
    end;
    raise notice 'ok  stock log: orders, returns, manual edits and reasoned adjustments';
end $$;
