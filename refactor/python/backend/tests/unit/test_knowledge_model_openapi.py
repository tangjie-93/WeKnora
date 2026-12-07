"""Exercise the final HTTP-published schema, including model OpenAPI wrapper installation."""
import re

import pytest
from test_auth import auth  # noqa: F401
from test_knowledge_base_model_bindings import model
from test_knowledge_bases import create, listing
from test_knowledge_bases import kb as kb_fixture
from test_openapi import assert_shape, resolve

kb = kb_fixture


def test_final_http_openapi_four_fields_and_actual_safe_payloads(kb):
    document = kb[0].get('/openapi.json').json()
    schemas = document['components']['schemas']
    for name in ['CreateKnowledgeBaseRequest', 'PatchKnowledgeBaseRequest']:
        schema = schemas[name]
        assert schema['additionalProperties'] is False
        expected = {'name', 'description', 'embedding_model_id', 'summary_model_id'}
        assert set(schema['properties']) == expected | ({'type'} if name.startswith('Create') else set())
        for field in ['embedding_model_id', 'summary_model_id']:
            spec = schema['properties'][field]
            assert spec['type'] == 'string' and spec['maxLength'] == 64
            assert 'enum' not in spec and 'const' not in spec
            for value in ['', 'a', 'a' * 64, 'A-._:9']:
                assert re.search(spec['pattern'], value)
            for value in ['a\n', 'a' * 65, '_a', '中', ' a']:
                assert not re.search(spec['pattern'], value)
            assert ('default' in spec) == name.startswith('Create')
    for name in ['KnowledgeBaseCreated', 'KnowledgeBaseListed', 'KnowledgeBaseDetail']:
        schema = schemas[name]
        assert 'model_bindings' in schema['required']
        bindings = resolve(document, schema['properties']['model_bindings'])
        assert set(bindings['required']) == {'embedding', 'summary'}
        assert bindings['additionalProperties'] is False
        for key, purpose in [('embedding', 'Embedding'), ('summary', 'KnowledgeQA')]:
            branches = resolve(document, bindings['properties'][key])['oneOf']
            assert len(branches) == 3
            for branch in branches:
                assert branch['additionalProperties'] is False
                assert set(branch['required']) == {'configured', 'status', 'model'}
                if branch['properties']['status']['const'] == 'configured_unchecked':
                    safe = resolve(document, branch['properties']['model'])
                    assert set(safe['required']) == {'id', 'name', 'display_name', 'type', 'status'}
                    assert safe['additionalProperties'] is False
                    assert safe['properties']['type']['const'] == purpose
                    assert safe['properties']['status']['const'] == 'active'
    model(kb)
    model(kb, 'qa', 'KnowledgeQA')
    response = create(kb, embedding_model_id='embed', summary_model_id='qa')
    assert response.status_code == 201
    assert_shape(document, schemas['KnowledgeCreateSuccess'], response.json())
    assert_shape(document, schemas['KnowledgeListSuccess'], listing(kb).json())
    identifier = response.json()['data']['id']
    for method, body in [('get', None), ('patch', {'summary_model_id': ''})]:
        result = kb[0].request(method, f'/api/v1/knowledge-bases/{identifier}', headers=kb[4],
                               **({'json': body} if body else {}))
        assert result.status_code == 200
        success = document['paths']['/api/v1/knowledge-bases/{id}'][method]['responses']['200']
        assert_shape(document, success['content']['application/json']['schema'], result.json())


@pytest.mark.parametrize('method,path', [('post', '/api/v1/knowledge-bases/create'),
                                        ('patch', '/api/v1/knowledge-bases/{id}')])
def test_published_model_fixed_errors_and_examples(kb, method, path):
    document = kb[0].get('/openapi.json').json()
    operation = document['paths'][path][method]
    expected = {('400', 1000, 'Invalid knowledge base model ID'),
                ('400', 1000, 'Knowledge base model type does not match purpose'),
                ('404', 1003, 'Knowledge base model not found'),
                ('503', 1008, 'Knowledge base model configuration is outside supported scope')}
    observed = set()
    for status, response in operation['responses'].items():
        content = response['content']['application/json']
        for example in content.get('examples', {}).values():
            value = example['value']
            assert_shape(document, content['schema'], value)
            if 'error' in value:
                observed.add((status, value['error']['code'], value['error']['message']))
    assert expected <= observed
    for example in operation['requestBody']['content']['application/json']['examples'].values():
        schema = document['components']['schemas']['CreateKnowledgeBaseRequest' if method == 'post' else 'PatchKnowledgeBaseRequest']
        assert_shape(document, schema, example['value'])
