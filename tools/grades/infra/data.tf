# Single table (see README): the daily checks (LATEST, GRADES#<student>, RUN) and your notes
# (NOTE#<student>), which the check never writes. RUN rows expire after 90 days.
resource "aws_dynamodb_table" "main" {
  name                        = "family-grades"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "pk"
  range_key                   = "sk"
  deletion_protection_enabled = true

  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "expires"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }

  lifecycle { prevent_destroy = true }
}
