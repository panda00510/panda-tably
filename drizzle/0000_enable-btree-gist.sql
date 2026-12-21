-- 订座防撞单依赖它：EXCLUDE USING gist (table_id WITH =, during WITH &&)
-- 普通整数列要参与 GiST 排他约束，必须有 btree_gist 提供的运算符类。
CREATE EXTENSION IF NOT EXISTS btree_gist;
