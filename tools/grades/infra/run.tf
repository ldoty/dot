# The daily grades check (api/run.mjs), apart from the page and its API. Once a day it signs in to
# PowerSchool with the parent login in SSM, keeps the grades in this tool's table, and texts the
# recipients through the Dot-y number. Its role reaches this table, the daily send limit, the
# recipients' verified phone (AdminGetUser), and two SecureStrings: the login and Twilio's sending key.

variable "recipients" {
  description = "Cognito usernames (subs) who get the daily text"
  type        = list(string)
  default = [
    "44f8c468-4011-70b8-76aa-ec2b68b0b004", # Luke
    "44e8b458-7001-701d-0fdb-3ae073529f53", # Amanda
  ]
}

locals {
  login_param  = "/family/grades/powerschool" # SecureString set by hand: {"account":"…","password":"…"}
  twilio_param = "/family/sms/twilio"         # SecureString set by hand (platform/api/twilio.mjs)
  param_arn    = "arn:aws:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter"
}

data "aws_caller_identity" "current" {}

# The daily limit on what Dot-y sends unasked (tools/sms/infra/sends.tf)
data "aws_ssm_parameter" "sends_table_arn" {
  name = "/family/sms/sends-table-arn"
}

data "archive_file" "run" {
  type        = "zip"
  output_path = "${path.module}/.build/run.zip"
  source {
    content  = file("${path.module}/../api/run.mjs")
    filename = "run.mjs"
  }
  source {
    content  = file("${path.module}/../api/powerschool.mjs")
    filename = "powerschool.mjs"
  }
  source {
    content  = file("${path.module}/../../../platform/api/twilio.mjs")
    filename = "twilio.mjs"
  }
  source {
    content  = file("${path.module}/../../../platform/api/send-limit.mjs")
    filename = "send-limit.mjs"
  }
}

resource "aws_iam_role" "run" {
  name = "family-grades-run"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy_attachment" "run_logs" {
  role       = aws_iam_role.run.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "run" {
  role = aws_iam_role.run.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      # No delete: it adds checks and never removes anything (people's notes are safe from it)
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query"], Resource = aws_dynamodb_table.main.arn },
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:PutItem"], Resource = nonsensitive(data.aws_ssm_parameter.sends_table_arn.value) },
      {
        # A recipient's verified phone, nothing else about them
        Effect   = "Allow"
        Action   = "cognito-idp:AdminGetUser"
        Resource = "arn:aws:cognito-idp:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:userpool/${local.pool_id}"
      },
      { Effect = "Allow", Action = "ssm:GetParameter", Resource = ["${local.param_arn}${local.login_param}", "${local.param_arn}${local.twilio_param}"] },
    ]
  })
}

resource "aws_lambda_function" "run" {
  function_name                  = "family-grades-run"
  role                           = aws_iam_role.run.arn
  runtime                        = "nodejs22.x"
  handler                        = "run.handler"
  filename                       = data.archive_file.run.output_path
  source_code_hash               = data.archive_file.run.output_base64sha256
  timeout                        = 300 # two requests per class per graded term, one after another
  memory_size                    = 256
  reserved_concurrent_executions = 1 # one sign-in at a time
  environment {
    variables = {
      TABLE        = aws_dynamodb_table.main.name
      BASE_URL     = "https://cie.powerschool.com"
      LOGIN_PARAM  = local.login_param
      TWILIO_PARAM = local.twilio_param
      USER_POOL_ID = local.pool_id
      RECIPIENTS   = join(",", var.recipients)
      SENDS_TABLE  = element(split("/", nonsensitive(data.aws_ssm_parameter.sends_table_arn.value)), 1)
      TIME_ZONE    = "America/New_York"
    }
  }
}

resource "aws_cloudwatch_log_group" "run" {
  name              = "/aws/lambda/${aws_lambda_function.run.function_name}"
  retention_in_days = 30
}

# 21:00 UTC: 4 pm Eastern in winter, 5 pm in summer, after the school day either way
resource "aws_cloudwatch_event_rule" "daily" {
  name                = "family-grades-daily"
  description         = "Check grades on PowerSchool and text them"
  schedule_expression = "cron(0 21 * * ? *)"
}

resource "aws_cloudwatch_event_target" "daily" {
  rule = aws_cloudwatch_event_rule.daily.name
  arn  = aws_lambda_function.run.arn
}

resource "aws_lambda_permission" "daily" {
  statement_id  = "AllowDaily"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.run.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.daily.arn
}

# Lambda retries a failed async run twice by default: that could text twice, so don't
resource "aws_lambda_function_event_invoke_config" "run" {
  function_name          = aws_lambda_function.run.function_name
  maximum_retry_attempts = 0
}
